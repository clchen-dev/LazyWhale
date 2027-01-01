// Connecting a mailbox on the Connections page: the address, and a code made for this at the mail
// service. The server tries both before it keeps them (app/server/src/core/mailbox.ts); the code is typed in once and never shown.
import { useId, useState } from 'react';
import type { AppConnection } from '@ws/shared';
import { api, ApiError, errorText } from '../api';
import { safeHref } from '../lib/safeHref';
import { tr } from '../lib/i18n';
import { toast } from '../store';

const secret = { type: 'password', autoComplete: 'new-password', spellCheck: false, 'data-1p-ignore': true } as const;

export function MailConnect({ c, onDone, onCancel }: { c: AppConnection; onDone: () => Promise<unknown>; onCancel?: () => void }) {
  const id = useId();
  const how = c.connect!;
  const [address, setAddress] = useState(c.account ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setBad(null);
    try {
      const { account } = await api.connectMail(c.id, address, code);
      setCode('');
      toast(tr(`${c.name} 已连接：${account}`, `${c.name} connected: ${account}`));
      await onDone();
    } catch (e) { setBad(e instanceof ApiError ? e.message : errorText(e)); } finally { setBusy(false); }
  };
  return (
    <form className="mailc" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <ol className="mailc-steps">{how.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      <p><a className="btn sm" href={safeHref(how.url)} target="_blank" rel="noopener noreferrer">{tr('打开这个页面', 'Open that page')} ↗</a></p>
      <div className="toolf">
        <label htmlFor={`${id}a`}>{tr('邮箱地址', 'Mail address')}</label>
        <input id={`${id}a`} className="input" type="text" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} value={address} placeholder={how.example} onChange={(e) => setAddress(e.target.value)} />
        <label htmlFor={`${id}c`}>{how.code}</label>
        <input id={`${id}c`} className="input" {...secret} value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      {bad && <p className="capp-test bad" role="alert">{bad}</p>}
      <p className="dim small">{tr('LazyWhale 只读取收件箱，不发信、不删信，也不会标为已读。新邮件的内容会交给 Claude 判断是否需要提醒你。密码只保存在这台 Mac 的钥匙串中。', 'LazyWhale only reads the inbox: it sends nothing, deletes nothing and marks nothing as read. The text of new mail is given to Claude to judge whether it needs you. The code is kept only in this Mac\'s Keychain.')}</p>
      <div className="capp-do">
        <button type="submit" className="btn sm you" disabled={busy || !address.trim() || !code.trim()}>{busy ? tr('正在登录…', 'Signing in…') : tr('连接', 'Connect')}</button>
        {onCancel && <button type="button" className="btn sm" disabled={busy} onClick={onCancel}>{tr('取消', 'Cancel')}</button>}
      </div>
    </form>
  );
}
