// A Claude login that runs out soon: the chip next to the account, and the daily card on the 等你 page
// (app/server/src/core/loginExpiry.ts). Nothing is shown before the last days (app/shared/src/login.ts).
import { taskWords } from '../lib/taskWords';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { loginLeft, loginSpan, type ClaudeAccount, type QueueItem } from '@ws/shared';
import { api, errorText } from '../api';
import { hideItem, toast, unhideItem } from '../store';
import { tr } from '../lib/i18n';

/** Signed out, run out, or about to; nothing for a login that is fine. */
export function LoginChip({ a, now }: { a: ClaudeAccount; now: number }) {
  const left = loginLeft(a, now);
  if (left === null) return a.signedIn ? null : <span className="chip bad">{tr('需要重新登录', 'Signed out')}</span>;
  const at = new Date(a.expiresAt!).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (left <= 0) return <span className="chip bad" title={at}>{tr('登录已过期', 'Login expired')}</span>;
  const { n, unit } = loginSpan(left), s = n > 1 ? 's' : '';
  return <span className="chip you" title={at}>{unit === 'day' ? tr(`登录将在 ${n} 天内过期`, `Login expires within ${n} day${s}`) : tr(`登录将在 ${n} 小时内过期`, `Login expires within ${n} hour${s}`)}</span>;
}

export function LoginCard({ item }: { item: QueueItem }) {
  const [busy, setBusy] = useState(false);
  const ack = async () => {
    setBusy(true);
    hideItem(item.id);
    try { await api.accountsDo(`${String(item.meta?.account)}/ack`); toast(tr('知道了；如果仍未重新登录，明天会再次提醒', 'Noted; a reminder comes tomorrow if it is not signed in again by then')); } catch (e) { unhideItem(item.id); toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <article className={`card ${item.urgency === 1 ? 'you' : ''}`} aria-label={item.title}>
      <header className="card-h"><span className="chip">{tr('Claude 账号', 'Claude account')}</span><span className="title">{taskWords(item.title ?? '')}</span></header>
      {item.body && <div className="card-b"><p>{item.body}</p></div>}
      <div className="btns">
        <Link to="/settings/$section" params={{ section: 'accounts' }} className="btn you">{tr('去重新登录', 'Sign in again')}</Link>
        <button type="button" className="btn" disabled={busy} onClick={() => void ack()}>{tr('知道了', 'Acknowledge')}</button>
      </div>
    </article>
  );
}
