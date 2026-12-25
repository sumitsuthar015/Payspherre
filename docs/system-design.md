# PaySphere System Design & Architecture

> **Test only.** PaySphere uses fake banks (`SAHY`, `KONK`, `NILA`), fake money (integer paise), and a simulated NPCI switch. It is not connected to NPCI or any real bank.

This document maps PaySphere's actual implemented components alongside deployment-level system design concepts, so it stays completely honest about what runs in code versus what belongs to cloud infrastructure.

## 1. High-Level Payment & Data Flow

```mermaid
flowchart LR
  subgraph Clients["Clients (React 19 PWA)"]
    Cust["Customer App (/ & /upi)"]
    Staff["Staff Ops (/admin)"]
  end

  subgraph Api["API Gateway / Express 5 Server"]
    Sec["Security, Host Gate & Compression"]
    RL["Redis Rate Limiter"]
    PSP["Payer PSP (signs ReqPay/Refund/Return)"]
    Switch["NPCI Switch (routes & reconciles only)"]
    CB["Per-Bank Circuit Breaker"]
    Queue["Bounded Async Job Queue"]
    Cont["DB-First Containers + Snapshot Cache"]
    Hook["Signed Webhook Rail (/api/upi/webhooks/bank)"]
  end

  subgraph Banks["Isolated Bank Nodes"]
    SAHY["Sahyadri (SAHY)"]
    KONK["Konkan (KONK)"]
    NILA["Nila (NILA)"]
    Ext["External Bank (BANK_PROVIDER=http)"]
  end

  subgraph Data["State & Events"]
    Mongo["MongoDB Replica Set (ACID + Change Streams)"]
    Redis["Redis (OTP, Rate Limits, Cache, Pub/Sub)"]
  end

  Cust --> Sec
  Staff --> Sec
  Sec --> RL --> PSP
  PSP -->|"HMAC envelope"| Switch
  Switch --> CB
  CB --> SAHY
  CB --> KONK
  CB --> NILA
  CB -.->|"optional HTTP"| Ext
  Ext -.->|"202 + signed webhook"| Hook
  Hook --> Mongo
  SAHY --> Mongo
  KONK --> Mongo
  NILA --> Mongo
  Cont --> Mongo
  Cont --> Redis
  Queue --> Switch
  Redis -->|"optional multi-instance fan-out"| Sec
```

## 2. Two-Phase Payment, Timeout & Reconciliation Sequence

```mermaid
sequenceDiagram
  autonumber
  actor User as Customer (/upi)
  participant PSP as Payer PSP
  participant SW as NPCI Switch
  participant RBank as Remitter Bank
  participant BBank as Beneficiary Bank
  participant Rec as Reconciler Job

  User->>PSP: POST /api/upi/pay (Idempotency-Key, PIN)
  PSP->>SW: Signed ReqPay (no PIN logged)
  SW->>RBank: Debit (row lock + balanced JournalEntry)
  RBank-->>SW: DEBITED (or FAILED -> stop)
  SW->>BBank: Credit via SWITCH_SETTLEMENT
  alt Immediate credit success
    BBank-->>SW: CREDITED (00)
    SW-->>PSP: SUCCESS + server-confirmed notification
  else Timeout / 202 Pending
    BBank-->>SW: CREDIT_PENDING (91)
    SW-->>PSP: PENDING (never treated as FAILED)
    Rec->>BBank: Check beneficiary credit first
    alt Credit already posted
      Rec->>SW: Mark CREDITED -> SUCCESS
    else Not credited (or failed)
      Rec->>RBank: Reversal leg (REVERSAL_PENDING -> REVERSED)
    end
  end
```

## 3. DB-First User & Bank Containers

```mermaid
flowchart TD
  Req["Lookup / Refund Request"] --> Cache{"Redis Snapshot (60s TTL, hashed lookup key)"}
  Cache -->|"hit (non-sensitive profile)"| Fast["Return Snapshot"]
  Cache -->|"miss / Redis down"| DB["MongoDB Query (Authoritative Source)"]
  DB --> WriteBack["Populate Non-Sensitive Redis Snapshot"]
  Refund["POST /api/upi/payments/:txnId/refund"] --> Verify["verifyRefundAgainstLogs()"]
  Verify --> ULog["User Log: Payment + PaymentEvent + Refund sum"]
  Verify --> BLog["Bank Log: JournalEntry debit/credit/reversal legs"]
  ULog --> Gate{"Both OK?"}
  BLog --> Gate
  Gate -->|"Yes"| Move["Atomic headroom reserve + Switch refund"]
  Gate -->|"No"| Block["409 Conflict (no money moved)"]
```

## 4. Concept Coverage Matrix (Implemented vs Infrastructure)

| Concept | Status | Where / Notes |
|---|---|---|
| **Rate limiting** | Implemented | `server/src/middleware/rateLimit.js` (Redis-backed per-IP, login, OTP, PIN & refund limits) |
| **Caching** | Implemented | `server/src/utils/cache.js`, `containers.js` (short-TTL non-sensitive snapshots, hashed email/mobile keys), client `cache.js` |
| **Circuit breaker** | Implemented | `server/src/services/switch/circuitBreaker.js` (`CLOSED → OPEN → HALF_OPEN` per bank code) |
| **Message / job queue** | Implemented | `server/src/services/jobQueue.js` (in-process bounded concurrency, retries & deduplication; swap for BullMQ/SQS at scale) |
| **Fault tolerance** | Implemented | Idempotency keys, conditional transactions, `PENDING` on timeout, `reconciler.js`, Redis fallback to DB |
| **Event-driven architecture** | Implemented | MongoDB change streams → SSE (`/api/upi/events`), optional Redis pub/sub (`config/pubsub.js`), signed bank webhooks |
| **API gateway** | Partial | Express 5 edge (`app.js`: host gating, security headers, compression, rate limit). Dedicated L7 gateway (Kong/Nginx) sits outside app |
| **Microservices / Monolith** | Modular Monolith | Single deployable API with strict module boundaries (`psp/`, `switch/`, `banks/`, `providers/`). `mockBankServer.js` demonstrates splitting an external bank over HTTP |
| **Replication** | Infrastructure + Code | MongoDB replica set (required for ACID transactions & change streams) |
| **Load balancing** | Deployment | Handled by Render / Nginx reverse proxy across stateless API instances (enable Redis pub/sub for SSE fan-out) |
| **CDN** | Deployment | Render static hosting / edge caching for `dist-customer` & `dist-staff` assets |
| **Horizontal / Vertical scaling** | Deployment | Stateless JWT API + Redis shared limits/cache support horizontal scaling; DB sizing handles vertical scaling |
| **Database sharding** | Future Architecture | Not needed at student scale; shard key candidate is `bankCode` or `customerId` if write volume exceeds a single replica set |
| **Partitioning** | Future Architecture | Append-only collections (`JournalEntry`, `PaymentEvent`, `ServiceMessageLog`) partition cleanly by month (`createdAt`) |
| **Consistent hashing** | Future Architecture | Applicable if routing stateless cache/queue shards across multiple Redis nodes |
| **CAP theorem** | Design Principle | Money ledger chooses **CP** (MongoDB transactions & row locks refuse conflicting writes during partition); read snapshots/notifications tolerate brief staleness (**AP** cache fallback) |

## 5. Key Safety Invariants

- Integer paise everywhere; no floating-point currency math.
- `npciSwitch` and `payerPsp` never import `Account`, `Ledger`, `JournalEntry`, or `bcrypt`, and never inspect `balancePaise` or `pinHash`.
- Every ledger correction or reversal is a new append-only double-entry `JournalEntry`.
- Sensitive secrets (passwords, UPI PINs, app lock PINs, CVVs, OTPs) are hashed and never logged or placed in Redis snapshots.
- Simulator and test clock endpoints are gated by `ENABLE_SIMULATOR` and require staff authentication.
