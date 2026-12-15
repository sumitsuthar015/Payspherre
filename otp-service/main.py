"""PaySphere email OTP service.

Makes a random 6-digit OTP when asked, checks it later, and never stores the code itself.
Run:  uvicorn main:app --port 8000
"""
import hashlib
import hmac
import os
import logging
import secrets
import smtplib
import threading
import time
from email.message import EmailMessage
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

for line in Path(__file__).with_name(".env").read_text(encoding="utf-8-sig").splitlines():
    line = line.strip()
    if line and not line.startswith("#") and "=" in line:
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip("\"'"))

TTL_SECONDS = 300          # a code works for 5 minutes
MAX_TRIES = 5              # wrong guesses before the code is thrown away
RESEND_WAIT = 30           # seconds between two requests for the same email
MAX_PER_HOUR = 5           # codes per email per hour

app = FastAPI(title="PaySphere OTP service", docs_url=None, redoc_url=None)
logger = logging.getLogger("paysphere.otp")
_lock = threading.Lock()
_codes: dict[str, dict] = {}   # email -> {hash, salt, expires, tries}
_sent: dict[str, list] = {}    # email -> send times in the last hour


class Send(BaseModel):
    email: str = Field(min_length=5, max_length=254)


class Check(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    otp: str = Field(pattern=r"^\d{6}$")


def api_key(x_api_key: str = Header(default="")):
    """Only the PaySphere server, which knows the shared key, may call this service."""
    expected = os.environ.get("OTP_API_KEY", "")
    if len(expected) < 16 or not hmac.compare_digest(x_api_key.encode(), expected.encode()):
        raise HTTPException(401, "Bad API key")


def _hash(code: str, salt: str) -> str:
    return hashlib.sha256(f"{salt}:{code}".encode()).hexdigest()


def _email_otp(address: str, code: str) -> bool:
    host = os.environ.get("SMTP_HOST")
    username = os.environ.get("SMTP_USERNAME")
    password = os.environ.get("SMTP_PASSWORD")
    sender = os.environ.get("SMTP_FROM", username or "")
    if not host or not sender:
        return False
    message = EmailMessage()
    message["Subject"] = "Your PaySphere sign-in code"
    message["From"] = sender
    message["To"] = address
    message.set_content(f"Your PaySphere sign-in code is {code}. It expires in 5 minutes.")
    try:
        port = int(os.environ.get("SMTP_PORT", "587"))
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=10) as smtp:
                if username:
                    smtp.login(username, password or "")
                smtp.send_message(message)
        else:
            with smtplib.SMTP(host, port, timeout=10) as smtp:
                smtp.starttls()
                if username:
                    smtp.login(username, password or "")
                smtp.send_message(message)
        return True
    except (OSError, smtplib.SMTPException, ValueError):
        logger.warning("Could not send OTP email through configured SMTP server")
        raise HTTPException(503, "Could not send OTP email. Check SMTP settings") from None


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/otp/send", dependencies=[Depends(api_key)])
def send(body: Send):
    address = body.email.strip().lower()
    if "@" not in address or "." not in address.rsplit("@", 1)[-1]:
        raise HTTPException(400, "Invalid email address")
    now = time.time()
    with _lock:
        recent = [t for t in _sent.get(address, []) if now - t < 3600]
        if recent and now - recent[-1] < RESEND_WAIT:
            raise HTTPException(429, "Wait a few seconds before asking again")
        if len(recent) >= MAX_PER_HOUR:
            raise HTTPException(429, "Too many codes requested. Try later")
        code = f"{secrets.randbelow(1_000_000):06d}"
        salt = secrets.token_hex(8)
        _codes[address] = {"hash": _hash(code, salt), "salt": salt, "expires": now + TTL_SECONDS, "tries": 0}
        _sent[address] = recent + [now]
    if not _email_otp(address, code):
        raise HTTPException(503, "Email delivery is not configured or is unavailable")
    return {"sent": True, "delivered": True}


@app.post("/otp/verify", dependencies=[Depends(api_key)])
def verify(body: Check):
    address = body.email.strip().lower()
    with _lock:
        row = _codes.get(address)
        if not row or row["expires"] < time.time():
            _codes.pop(address, None)
            return {"valid": False}
        row["tries"] += 1
        if row["tries"] > MAX_TRIES:
            _codes.pop(address, None)
            return {"valid": False}
        ok = hmac.compare_digest(row["hash"], _hash(body.otp, row["salt"]))
        if ok:
            del _codes[address]   # a code works only once
        return {"valid": ok}
