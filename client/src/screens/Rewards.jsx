import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, rupees, useRun } from '../lib/ui.jsx';
import Icon from '../components/Icon.jsx';

// Matches server rule: every payment/bill of Rs 100 or more earns one scratch card
const OFFERS = [
  ['electricity', 'bolt', 'Electricity bill', 'Earn a scratch card on bills of ₹100+'],
  ['broadband', 'wifi', 'Broadband bill', 'Earn a scratch card on bills of ₹100+'],
];

const SCRATCH_THRESHOLD = 42; // % cleared before auto-peeling the rest of the foil
const BURST_PIECES = [
  { x: -112, y: -96, r: -48, c: '#38bdf8', d: 0, w: 9, h: 5 },
  { x: -84, y: -124, r: 62, c: '#fbbf24', d: 30, w: 7, h: 7 },
  { x: -38, y: -132, r: -30, c: '#34d399', d: 20, w: 10, h: 5 },
  { x: 18, y: -138, r: 50, c: '#60a5fa', d: 40, w: 6, h: 6 },
  { x: 74, y: -120, r: -70, c: '#f59e0b', d: 10, w: 10, h: 5 },
  { x: 112, y: -88, r: 40, c: '#22c55e', d: 35, w: 7, h: 7 },
  { x: -126, y: -32, r: 85, c: '#f472b6', d: 15, w: 8, h: 5 },
  { x: 128, y: -24, r: -85, c: '#818cf8', d: 25, w: 9, h: 5 },
  { x: -120, y: 40, r: -55, c: '#fbbf24', d: 45, w: 6, h: 6 },
  { x: 122, y: 48, r: 72, c: '#38bdf8', d: 20, w: 8, h: 5 },
  { x: -94, y: 102, r: 35, c: '#34d399', d: 50, w: 9, h: 5 },
  { x: 96, y: 98, r: -42, c: '#f472b6', d: 15, w: 6, h: 6 },
  { x: -46, y: 118, r: -28, c: '#60a5fa', d: 30, w: 7, h: 7 },
  { x: 48, y: 120, r: 44, c: '#fbbf24', d: 5, w: 10, h: 5 },
];

function fmtRupees(paise) {
  return rupees(paise).replace(/\.00$/, '');
}

function fmtShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// Detect whether the browser reliably animates discrete display + overlay exit transitions
let cachedDisplayTransition;
function supportsTopLayerExit() {
  if (!window.CSS?.supports?.('overlay', 'auto') || !window.CSS?.supports?.('transition-behavior', 'allow-discrete')) {
    return false;
  }
  if (cachedDisplayTransition === undefined) {
    if (!document.body) return false;
    const probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = 'none';
    cachedDisplayTransition = getComputedStyle(probe).display === 'block';
    probe.remove();
  }
  return cachedDisplayTransition;
}

async function closeTopLayer(dialog) {
  if (!dialog || !dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const anims = dialog.getAnimations({ subtree: true });
    if (anims.length > 0) {
      await Promise.race([
        Promise.allSettled(anims.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 420)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  if (dialog.open) dialog.close();
}

// Draws a crisp metallic silver-platinum foil layer with subtle micro-lines and sheen
function paintFoil(ctx, w, h, isBill) {
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h);

  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#94a3b8');
  grad.addColorStop(0.26, '#e2e8f0');
  grad.addColorStop(0.52, '#cbd5e1');
  grad.addColorStop(0.76, '#f1f5f9');
  grad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle brushed diagonal foil lines
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
  ctx.lineWidth = 6;
  for (let x = -h; x < w + h; x += 22) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + h * 0.72, h);
    ctx.stroke();
  }
  ctx.restore();

  // Corner speckle stars for a tactile scratch-card look
  ctx.save();
  ctx.fillStyle = 'rgba(30, 58, 138, 0.14)';
  const dots = [
    [0.14, 0.18, 4], [0.85, 0.2, 3.5], [0.18, 0.82, 3.5], [0.84, 0.8, 4.5],
    [0.28, 0.28, 2.5], [0.74, 0.72, 2.5], [0.76, 0.28, 2], [0.24, 0.72, 2],
  ];
  for (const [rx, ry, r] of dots) {
    ctx.beginPath();
    ctx.arc(w * rx, h * ry, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Center seal & callout text
  ctx.save();
  const cx = w / 2;
  const cy = h / 2 - 12;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.beginPath();
  ctx.arc(cx, cy, 34, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(30, 58, 138, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.arc(cx, cy, 29, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = '#1e3a8a';
  ctx.font = '700 20px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(isBill ? '⚡' : '₹', cx, cy + 1);

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 15px system-ui, -apple-system, sans-serif';
  ctx.fillText('Scratch here', cx, cy + 52);

  ctx.fillStyle = '#334155';
  ctx.font = '500 12px system-ui, -apple-system, sans-serif';
  ctx.fillText('Drag or swipe to reveal', cx, cy + 72);
  ctx.restore();
}

const isCardOpened = (c) => c.rewardPaise !== null || Boolean(c.rewardGiftCard);

const BRAND_BG = {
  amazon: 'linear-gradient(135deg, #1f2937 0%, #374151 58%, #b45309 100%)',
  spotify: 'linear-gradient(135deg, #052e16 0%, #14532d 55%, #16a34a 100%)',
  coffee: 'linear-gradient(135deg, #451a03 0%, #78350f 55%, #b45309 100%)',
  foodbox: 'linear-gradient(135deg, #7c2d12 0%, #c2410c 55%, #ea580c 100%)',
  cinema: 'linear-gradient(135deg, #2e1065 0%, #581c87 55%, #7c3aed 100%)',
  paysphere: 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 52%, #2563eb 100%)',
};

export default function Rewards({ token, account, logout, onBill, onClaimed }) {
  const [cards, setCards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('all'); // 'all' | 'ready' | 'claimed'
  const [activeCard, setActiveCard] = useState(null);
  const [error, run] = useRun(logout);

  const load = useCallback(async () => {
    try {
      const data = await api('/upi/rewards', { token });
      setCards(data);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { run(load); }, [load]);

  const claimCard = useCallback(async (cardId) => {
    const res = await api(`/upi/rewards/${cardId}/claim`, { token, body: {} });
    const rewardType = res?.rewardType || (res?.rewardGiftCard ? 'gift_card' : 'cash');
    const rewardPaise = rewardType === 'cash' ? (res?.rewardPaise ?? 0) : 0;
    const rewardGiftCard = res?.rewardGiftCard || null;
    setCards((prev) => prev.map((c) => (
      c.id === cardId ? { ...c, rewardType, rewardPaise, rewardGiftCard } : c
    )));
    if (onClaimed) onClaimed();
    return { rewardType, rewardPaise, rewardGiftCard };
  }, [token, onClaimed]);

  const redeemVoucher = useCallback(async (gcId) => {
    const res = await api(`/upi/gift-cards/${gcId}/redeem`, { token, body: {} });
    const updated = res?.card || null;
    if (updated) {
      setCards((prev) => prev.map((c) => (
        c.rewardGiftCard?.id === gcId ? { ...c, rewardGiftCard: updated } : c
      )));
    }
    if (onClaimed) onClaimed();
    return updated;
  }, [token, onClaimed]);

  const { total, gcCount, readyCount, claimedCount, visibleCards } = useMemo(() => {
    let totalSum = 0;
    let readyN = 0;
    let gcN = 0;
    for (const c of cards) {
      if (!isCardOpened(c)) readyN += 1;
      else if (c.rewardGiftCard) gcN += 1;
      else totalSum += c.rewardPaise || 0;
    }
    const filtered = filter === 'ready'
      ? cards.filter((c) => !isCardOpened(c))
      : filter === 'claimed'
        ? cards.filter((c) => isCardOpened(c))
        : cards;
    return {
      total: totalSum,
      gcCount: gcN,
      readyCount: readyN,
      claimedCount: cards.length - readyN,
      visibleCards: filtered,
    };
  }, [cards, filter]);

  const closeModal = useCallback((refreshAfter) => {
    setActiveCard(null);
    if (refreshAfter) run(load);
  }, [load]);

  return (
    <div className="rewards">
      <div className="earned">
        <div className="earned-top">
          <small>Total cashback earned</small>
          <span className={`earned-pill ${readyCount > 0 ? 'has-ready' : ''}`}>
            {readyCount} {readyCount === 1 ? 'card' : 'cards'} ready
          </span>
        </div>
        <div className="earned-value">
          <b>{fmtRupees(total)}</b>
        </div>
        <small>
          Credited to {account.bankCode} •• {account.last4}
          {gcCount > 0 ? ` · ${gcCount} gift ${gcCount === 1 ? 'card' : 'cards'} won` : ''}
          {claimedCount > 0 ? ` · ${claimedCount} claimed` : ''}
        </small>
      </div>

      <div className="heading rewards-head">
        <h2>Your rewards</h2>
        <div className="rewards-tabs" role="tablist" aria-label="Filter reward cards">
          {[
            ['all', `All (${cards.length})`],
            ['ready', `Ready (${readyCount})`],
            ['claimed', `Claimed (${claimedCount})`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              className={`rewards-tab ${filter === key ? 'active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="cards" aria-label="Loading rewards">
          <div className="reward-skeleton" />
          <div className="reward-skeleton" />
          <div className="reward-skeleton" />
        </div>
      ) : visibleCards.length === 0 ? (
        <div className="rewards-empty">
          <i className="bubble plain"><Icon name="gift" /></i>
          <b>
            {cards.length === 0
              ? 'No scratch cards yet'
              : filter === 'ready'
                ? 'All caught up!'
                : 'No claimed rewards yet'}
          </b>
          <small>
            {cards.length === 0
              ? 'Pay ₹100 or more on any payment or bill to unlock a scratch card.'
              : filter === 'ready'
                ? 'Make a payment of ₹100+ to earn your next scratch card.'
                : 'Open a ready scratch card to claim cashback.'}
          </small>
        </div>
      ) : (
        <div className="cards">
          {visibleCards.map((c, idx) => {
            const opened = isCardOpened(c);
            const gc = c.rewardGiftCard;
            const dateText = fmtShortDate(c.at);
            return (
              <button
                key={c.id}
                type="button"
                style={{ '--stagger': `${Math.min(idx, 8) * 35}ms` }}
                className={`reward ${opened ? 'opened' : 'unopened'}${gc ? ' gift-won' : ''}`}
                onClick={() => setActiveCard(c)}
              >
                {!opened && <span className="reward-badge">Tap to scratch</span>}
                {gc && (
                  <span className={`reward-badge ${gc.status === 'redeemed' ? 'done' : 'gc'}`}>
                    {gc.status === 'redeemed' ? 'Redeemed' : 'Redeem'}
                  </span>
                )}
                {gc ? (
                  <i className="bubble reward-gc-emblem" style={{ background: BRAND_BG[gc.brand] || BRAND_BG.paysphere }}>
                    {gc.monogram || 'G'}
                  </i>
                ) : (
                  <i className={`bubble ${opened ? 'ok' : 'foil-icon'}`}>
                    <Icon name={opened ? 'cash' : c.bill ? 'bolt' : 'gift'} />
                  </i>
                )}
                <b>
                  {gc
                    ? `${gc.brandName} ${fmtRupees(gc.amountPaise)}`
                    : opened
                      ? `${fmtRupees(c.rewardPaise)} won`
                      : c.bill
                        ? 'Bill reward'
                        : 'Reward card'}
                </b>
                <small>{c.from}{dateText ? ` · ${dateText}` : ''}</small>
              </button>
            );
          })}
        </div>
      )}

      <div className="heading"><h2>Active offers</h2></div>
      <div className="list">
        {OFFERS.map(([type, icon, name, text]) => (
          <button key={type} type="button" onClick={() => onBill(type)}>
            <i className="bubble plain"><Icon name={icon} /></i>
            <span><b>{name}</b><small>{text}</small></span>
            <strong>Pay</strong>
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}

      {activeCard && (
        <ScratchCardDialog
          card={activeCard}
          onClaim={claimCard}
          onRedeem={redeemVoucher}
          onClose={closeModal}
        />
      )}
    </div>
  );
}

// Native modal dialog with real HiDPI canvas scratching, random cash or brand gift card reveal & redeem
export function ScratchCardDialog({ card, onClaim, onRedeem, onClose }) {
  const alreadyOpened = isCardOpened(card);
  const dialogRef = useRef(null);
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const onClaimRef = useRef(onClaim);
  const onCloseRef = useRef(onClose);
  const claimingRef = useRef(false);
  const initialPrize = alreadyOpened
    ? (card.rewardGiftCard
      ? { rewardType: 'gift_card', rewardPaise: 0, rewardGiftCard: card.rewardGiftCard }
      : { rewardType: 'cash', rewardPaise: card.rewardPaise, rewardGiftCard: null })
    : null;
  const wonRef = useRef(initialPrize);
  const drawingRef = useRef(false);
  const lastPtRef = useRef(null);
  const moveTickRef = useRef(0);
  const scratchedEnoughRef = useRef(alreadyOpened);

  const [won, setWon] = useState(initialPrize);
  const [shown, setShown] = useState(initialPrize?.rewardType === 'cash' ? initialPrize.rewardPaise : 0);
  const [claiming, setClaiming] = useState(false);
  const [redeeming, setRedeeming] = useState(false);
  const [revealed, setRevealed] = useState(alreadyOpened);
  const [percent, setPercent] = useState(alreadyOpened ? 100 : 0);
  const [claimError, setClaimError] = useState('');
  const [redeemError, setRedeemError] = useState('');

  onClaimRef.current = onClaim;
  onCloseRef.current = onClose;

  const requestClose = useCallback(async (needsRefresh = false) => {
    if (claimingRef.current) return;
    const dialog = dialogRef.current;
    if (dialog) await closeTopLayer(dialog);
    onCloseRef.current(needsRefresh);
  }, []);

  // Mount-only dialog lifecycle (never tears down on parent re-renders or state flips!)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();

    const handleCancel = (e) => {
      e.preventDefault();
      if (!claimingRef.current) requestClose(Boolean(wonRef.current !== null && !alreadyOpened));
    };
    const handlePointerDownOutside = (e) => {
      if (claimingRef.current) return;
      const r = dialog.getBoundingClientRect();
      const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      if (outside) requestClose(Boolean(wonRef.current !== null && !alreadyOpened));
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('pointerdown', handlePointerDownOutside);

    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('pointerdown', handlePointerDownOutside);
      if (dialog.open) dialog.close();
    };
  }, [alreadyOpened, requestClose]);

  // Paint metallic foil canvas once on mount for unopened cards
  useEffect(() => {
    if (alreadyOpened) return undefined;
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return undefined;
    const paint = () => {
      // Use unscaled layout dimensions so the foil stays sharp even during the entry scale transition
      const w = Math.max(220, stage.clientWidth || Math.round(stage.getBoundingClientRect().width));
      const h = Math.max(200, stage.clientHeight || Math.round(stage.getBoundingClientRect().height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintFoil(ctx, w, h, card.bill);
    };
    paint();
  }, [alreadyOpened, card.bill]);

  // Animated count-up once revealed for cash rewards (instant when prefers-reduced-motion is enabled)
  useEffect(() => {
    if (!revealed || !won || won.rewardType !== 'cash') return undefined;
    const target = won.rewardPaise ?? 0;
    if (alreadyOpened || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setShown(target);
      return undefined;
    }
    const start = performance.now();
    let frame;
    const tick = (now) => {
      const t = Math.min((now - start) / 650, 1);
      setShown(Math.round(target * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    const timer = setTimeout(() => { frame = requestAnimationFrame(tick); }, 180);
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); };
  }, [revealed, won, alreadyOpened]);

  const startClaimIfNeeded = useCallback(async () => {
    if (alreadyOpened || claimingRef.current || wonRef.current !== null) return;
    claimingRef.current = true;
    setClaiming(true);
    setClaimError('');
    try {
      const raw = await onClaimRef.current(card.id);
      const prize = typeof raw === 'number'
        ? { rewardType: 'cash', rewardPaise: raw, rewardGiftCard: null }
        : {
          rewardType: raw?.rewardType || (raw?.rewardGiftCard ? 'gift_card' : 'cash'),
          rewardPaise: raw?.rewardPaise ?? 0,
          rewardGiftCard: raw?.rewardGiftCard || null,
        };
      wonRef.current = prize;
      setWon(prize);
      if (scratchedEnoughRef.current) setRevealed(true);
    } catch (e) {
      setClaimError(e.message || 'Could not claim this reward right now');
    } finally {
      claimingRef.current = false;
      setClaiming(false);
    }
  }, [alreadyOpened, card.id]);

  const handleRedeem = async () => {
    const gc = won?.rewardGiftCard;
    if (!gc || !onRedeem || gc.status !== 'active') return;
    setRedeeming(true);
    setRedeemError('');
    try {
      const updated = await onRedeem(gc.id);
      if (updated) {
        const nextPrize = { ...won, rewardGiftCard: updated };
        wonRef.current = nextPrize;
        setWon(nextPrize);
      }
    } catch (e) {
      setRedeemError(e.message || 'Could not redeem gift card right now');
    } finally {
      setRedeeming(false);
    }
  };

  const measureCleared = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 0;
    const { width, height } = canvas;
    if (!width || !height) return 0;
    const step = Math.max(4, Math.floor(width / 28));
    const data = ctx.getImageData(0, 0, width, height).data;
    let totalPx = 0;
    let clearPx = 0;
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const idx = (y * width + x) * 4 + 3;
        totalPx += 1;
        if (data[idx] < 128) clearPx += 1;
      }
    }
    const pct = totalPx ? Math.round((clearPx / totalPx) * 100) : 0;
    setPercent(pct);
    if (pct >= SCRATCH_THRESHOLD && !scratchedEnoughRef.current) {
      scratchedEnoughRef.current = true;
      if (wonRef.current !== null) setRevealed(true);
    }
    return pct;
  }, []);

  const eraseAt = useCallback((clientX, clientY, isStart = false) => {
    const canvas = canvasRef.current;
    if (!canvas || revealed) return;
    const rect = canvas.getBoundingClientRect();
    const lw = canvas.clientWidth || rect.width;
    const lh = canvas.clientHeight || rect.height;
    if (!rect.width || !rect.height) return;
    const x = (clientX - rect.left) * (lw / rect.width);
    const y = (clientY - rect.top) * (lh / rect.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 44;
    if (isStart || !lastPtRef.current) {
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    ctx.restore();
    lastPtRef.current = { x, y };
  }, [revealed]);

  const onPointerDown = (e) => {
    if (revealed || claimError) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drawingRef.current = true;
    eraseAt(e.clientX, e.clientY, true);
    startClaimIfNeeded();
  };

  const onPointerMove = (e) => {
    if (!drawingRef.current || revealed) return;
    eraseAt(e.clientX, e.clientY, false);
    moveTickRef.current += 1;
    if (moveTickRef.current % 4 === 0) measureCleared();
  };

  const onPointerEnd = (e) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPtRef.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    measureCleared();
  };

  const revealInstantly = async () => {
    if (revealed) return;
    scratchedEnoughRef.current = true;
    setPercent(100);
    if (wonRef.current !== null) {
      setRevealed(true);
      return;
    }
    await startClaimIfNeeded();
  };

  const wonGc = won?.rewardType === 'gift_card' ? won.rewardGiftCard : null;
  const wonCash = won?.rewardType === 'cash' ? (won.rewardPaise ?? 0) : 0;
  const showConfetti = revealed && !alreadyOpened && (Boolean(wonGc) || wonCash > 0);
  const dateText = fmtShortDate(card.at);

  return createPortal(
    <dialog
      ref={dialogRef}
      className="reveal"
      aria-labelledby="reward-dialog-title"
    >
      <div className="reveal-shell">
        <button
          type="button"
          className="reveal-close"
          aria-label="Close reward card"
          disabled={claiming}
          onClick={() => requestClose(Boolean(won !== null && !alreadyOpened))}
        >
          <Icon name="close" />
        </button>

        <div className={`scratch ${revealed ? 'open' : ''} ${showConfetti ? 'celebrate' : ''}`}>
          {showConfetti && (
            <div className="confetti" aria-hidden="true">
              {BURST_PIECES.map((p, i) => (
                <i
                  key={i}
                  style={{
                    '--x': `${p.x}px`,
                    '--y': `${p.y}px`,
                    '--r': `${p.r}deg`,
                    '--c': p.c,
                    '--d': `${p.d}ms`,
                    width: `${p.w}px`,
                    height: `${p.h}px`,
                  }}
                />
              ))}
            </div>
          )}

          <div className="scratch-face">
            <h1 id="reward-dialog-title" className="scratch-title">
              {card.bill ? 'Bill cashback card' : 'PaySphere scratch card'}
            </h1>

            <div ref={stageRef} className="scratch-stage">
              <div className="prize" aria-live="polite">
                {claimError ? (
                  <>
                    <small className="prize-err-tag">Unavailable</small>
                    <p className="prize-err">{claimError}</p>
                  </>
                ) : wonGc ? (
                  <div className="prize-gc">
                    <span className="prize-gc-emblem" style={{ background: BRAND_BG[wonGc.brand] || BRAND_BG.paysphere }} aria-hidden="true">
                      {wonGc.monogram || 'G'}
                    </span>
                    <small>{wonGc.brandName} Gift Card</small>
                    <strong>{fmtRupees(wonGc.amountPaise)}</strong>
                    <code className="prize-gc-code">{wonGc.code}</code>
                    <span className={`prize-gc-status ${wonGc.status}`}>
                      {wonGc.status === 'redeemed' ? '✓ Redeemed' : wonGc.status === 'expired' ? 'Expired' : 'Test voucher · Active'}
                    </span>
                  </div>
                ) : won !== null ? (
                  <>
                    <span className="prize-seal" aria-hidden="true"><Icon name="check" /></span>
                    <small>{wonCash > 0 ? 'Cashback won' : 'Better luck next time'}</small>
                    <strong>{fmtRupees(shown)}</strong>
                    <span>From {card.from}{dateText ? ` · ${dateText}` : ''}</span>
                  </>
                ) : (
                  <>
                    <div className="prize-wait" aria-hidden="true" />
                    <small>{claiming ? 'Unlocking prize…' : 'Scratch to reveal'}</small>
                    <span>From {card.from}</span>
                  </>
                )}
              </div>

              {!alreadyOpened && (
                <canvas
                  ref={canvasRef}
                  className={`scratch-canvas ${revealed ? 'cleared' : ''}`}
                  aria-hidden="true"
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerEnd}
                  onPointerCancel={onPointerEnd}
                />
              )}
            </div>
          </div>
        </div>

        <div className="reveal-foot">
          {!revealed && !claimError ? (
            <>
              <div className="scratch-meter" aria-label={`Scratched ${percent} percent`}>
                <div className="scratch-meter-bar"><i style={{ transform: `scaleX(${Math.min(1, percent / SCRATCH_THRESHOLD)})` }} /></div>
                <small>{claiming ? 'Checking your reward…' : percent > 0 ? `${Math.min(100, Math.round((percent / SCRATCH_THRESHOLD) * 100))}% scratched` : 'Swipe across the silver foil'}</small>
              </div>
              <button
                type="button"
                className="reveal-action-ghost"
                disabled={claiming}
                onClick={revealInstantly}
              >
                {claiming ? 'Revealing…' : 'Tap to reveal'}
              </button>
            </>
          ) : claimError ? (
            <button type="button" className="reveal-action-primary" onClick={() => requestClose(true)} autoFocus>
              Close
            </button>
          ) : wonGc ? (
            <>
              <p>
                {wonGc.status === 'redeemed'
                  ? `${fmtRupees(wonGc.amountPaise)} credited to your primary bank account`
                  : `You won ${/^[aeiou]/i.test(wonGc.brandName) ? 'an' : 'a'} ${wonGc.brandName} gift card!`}
              </p>
              {redeemError && <p className="error">{redeemError}</p>}
              {wonGc.status === 'active' && onRedeem && (
                <button type="button" className="reveal-action-primary" disabled={redeeming} onClick={handleRedeem}>
                  {redeeming ? 'Redeeming…' : `Redeem ${fmtRupees(wonGc.amountPaise)}`}
                </button>
              )}
              <button
                type="button"
                className={wonGc.status === 'active' && onRedeem ? 'reveal-action-ghost' : 'reveal-action-primary'}
                onClick={() => requestClose(true)}
                autoFocus={wonGc.status !== 'active' || !onRedeem}
              >
                Done
              </button>
            </>
          ) : (
            <>
              <p>
                {alreadyOpened
                  ? 'Already credited to your primary account'
                  : wonCash > 0
                    ? 'Cashback credited to your primary account'
                    : 'Better luck next time!'}
              </p>
              <button type="button" className="reveal-action-primary" onClick={() => requestClose(false)} autoFocus>
                Done
              </button>
            </>
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
