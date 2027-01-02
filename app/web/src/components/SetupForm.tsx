// What an app has to know about the user before it can be read (docs/CONNECTORS.md), such as their Slack member ID: asked for
// on its row of the Connectors page. The server checks it and takes the value out of a pasted link (core/filledIn.ts).
import { useId, useState } from 'react';
import type { AppConnection } from '@ws/shared';
import { api, ApiError, errorText } from '../api';
import { tr } from '../lib/i18n';
import { toast } from '../store';

export function SetupForm({ c, onDone, onCancel }: { c: AppConnection; onDone: () => Promise<unknown>; onCancel?: () => void }) {
  const id = useId();
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(c.setup.map((x) => [x.key, x.value ?? ''])));
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setBad(null);
    try { await api.setUpConnection(c.id, typed); toast(tr('common.saved')); await onDone(); }
    catch (e) { setBad(e instanceof ApiError ? e.message : errorText(e)); } finally { setBusy(false); }
  };
  return (
    <form className="mailc" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      {c.setup.map((x) => (
        <div key={x.key}>
          {x.steps.length > 0 && <ol className="mailc-steps">{x.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
          <div className="toolf">
            <label htmlFor={id + x.key}>{x.title}</label>
            <input id={id + x.key} className="input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={typed[x.key]} placeholder={x.example} onChange={(e) => setTyped({ ...typed, [x.key]: e.target.value })} />
          </div>
        </div>
      ))}
      {bad && <p className="capp-test bad" role="alert">{bad}</p>}
      <div className="capp-do">
        <button type="submit" className="btn sm you" disabled={busy || c.setup.some((x) => !typed[x.key]?.trim())}>{tr('common.save')}</button>
        {onCancel && <button type="button" className="btn sm" disabled={busy} onClick={onCancel}>{tr('common.cancel')}</button>}
      </div>
    </form>
  );
}
