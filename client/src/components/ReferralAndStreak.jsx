import { useCallback, useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { api, rupees, useRun } from '../lib/ui.jsx';

const fmtRupees = (paise) => rupees(paise).replace(/\.00$/, '');

export function StreakCard({ streak }) {
  if (!streak) return null;
  return (
    <section className="streak-card" aria-label="Payment streak and badges">
      <div className="streak-head">
        <span className="streak-icon" aria-hidden="true"><Icon name="spark" /></span>
        <div className="streak-meta">
          <b>{streak.currentDays > 0 ? `${streak.currentDays}-day payment streak` : 'Start a payment streak'}</b>
          <small>Best: {streak.longestDays}d · {streak.paymentsCount} eligible payment{streak.paymentsCount === 1 ? '' : 's'}</small>
        </div>
      </div>
      <div className="streak-badges">
        {streak.badges.map((b) => (
          <span key={b.id} className={`streak-badge ${b.earned ? 'is-earned' : ''}`}>
            {b.earned && <Icon name="check" />}
            {b.label}
          </span>
        ))}
      </div>
    </section>
  );
}

export function ReferralCard({ referrals, token, logout, onApplied }) {
  const [redeemCode, setRedeemCode] = useState(() => {
    try { return localStorage.getItem('ps-ref-code') || ''; } catch { return ''; }
  });
  const [refMsg, setRefMsg] = useState('');
  const [refBusy, setRefBusy] = useState(false);
  const [copiedRef, setCopiedRef] = useState(false);
  const [error, run] = useRun(logout);

  if (!referrals?.referralCode) return null;

  const inviteUrl = `${window.location.origin}/upi?ref=${encodeURIComponent(referrals.referralCode)}`;

  const copyInvite = () => {
    navigator.clipboard?.writeText(inviteUrl).catch(() => {});
    setCopiedRef(true);
    setTimeout(() => setCopiedRef(false), 1600);
  };

  const shareInvite = async () => {
    const text = `Join PaySphere (test only) using my code ${referrals.referralCode} and we both get ₹25 after your first ₹100+ payment!`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'PaySphere Invite', text, url: inviteUrl });
        return;
      } catch { /* user cancelled or share unavailable */ }
    }
    copyInvite();
  };

  const applyReferral = (e) => {
    e.preventDefault();
    const cleaned = redeemCode.trim().toUpperCase();
    if (!cleaned) return;
    run(async () => {
      setRefBusy(true);
      setRefMsg('');
      try {
        const res = await api('/upi/referrals/redeem', { token, body: { code: cleaned } });
        try { localStorage.removeItem('ps-ref-code'); } catch { /* ignore */ }
        setRedeemCode('');
        setRefMsg(`Code ${res.referredByCode} applied! Make your first ₹100+ payment to unlock ${fmtRupees(res.bonusPaise)}.`);
        await onApplied?.();
      } finally {
        setRefBusy(false);
      }
    });
  };

  return (
    <section className="referral-card" aria-label="Invite and earn">
      <div className="referral-head">
        <div>
          <b>Invite &amp; earn {fmtRupees(referrals.bonusPaise)}</b>
          <small>Both get {fmtRupees(referrals.bonusPaise)} after their first ₹100+ payment.</small>
        </div>
        <span className="referral-pill">
          {referrals.invitedCount} invited · {fmtRupees(referrals.earnedPaise)}
        </span>
      </div>
      <div className="referral-code-row">
        <code className="referral-code">{referrals.referralCode}</code>
        <button type="button" className="chip" onClick={copyInvite}>
          {copiedRef ? 'Copied link' : 'Copy link'}
        </button>
        <button type="button" className="chip on" onClick={shareInvite}>
          Share
        </button>
      </div>
      {referrals.referredByCode ? (
        <small className="referral-status ok">
          Applied code <b className="mono">{referrals.referredByCode}</b>
          {referrals.referralRewardedAt ? ' · Bonus credited!' : ' · Complete a ₹100+ payment to unlock ₹25'}
        </small>
      ) : referrals.canRedeem && (
        <form className="referral-redeem" onSubmit={applyReferral}>
          <input
            name="refCode"
            value={redeemCode}
            onChange={(e) => setRedeemCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
            placeholder="Friend's code (e.g. PSAB12CD)"
            aria-label="Friend's referral code"
          />
          <button type="submit" disabled={refBusy || redeemCode.trim().length !== 8}>
            {refBusy ? 'Applying…' : 'Apply'}
          </button>
        </form>
      )}
      {refMsg && <p className="notice">{refMsg}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

export default function ReferralAndStreak({ token, logout, refreshKey = 0, className = '' }) {
  const [referrals, setReferrals] = useState(null);

  const load = useCallback(() => {
    let active = true;
    api('/upi/referrals', { token })
      .then((data) => { if (active && data) setReferrals(data); })
      .catch(() => {});
    return () => { active = false; };
  }, [token]);

  useEffect(() => load(), [load, refreshKey]);

  if (!referrals) return null;

  return (
    <div className={`referral-streak-group ${className}`.trim()}>
      <StreakCard streak={referrals.streak} />
      <ReferralCard referrals={referrals} token={token} logout={logout} onApplied={() => api('/upi/referrals', { token }).then(setReferrals).catch(() => {})} />
    </div>
  );
}
