// How much Claude Code asks before a step (settings.permission, app/server/src/settings.ts `permissionLevel`): in the setup guide
// and in Settings → Autopilot as three choices, above the waiting cards as a small menu. The other agents have no such
// choice: their commands run in a sandbox, and each step passes the gate.
import { useState } from 'react';
import type { PermissionLevel } from '@ws/shared';
import { api, errorText } from '../api';
import { confirmed } from '../lib/confirmed';
import { tr } from '../lib/i18n';
import { useSnapshot } from '../queries';
import { toast } from '../store';

const levels = (): { id: PermissionLevel; name: string; about: string }[] => [
  { id: 'ask', name: tr('askFirst.askFirst'), about: tr('askFirst.aCardBeforeEachStep') },
  { id: 'risky', name: tr('askFirst.onlyRisky'), about: tr('askFirst.ordinaryWorkRuns') },
  { id: 'all', name: tr('askFirst.withoutAsking'), about: tr('askFirst.anythingOnThisMac') },
];

function useLevel() {
  const now = useSnapshot().data?.status.permission, [busy, setBusy] = useState(false);
  const pick = async (to: PermissionLevel) => {
    if (to === now || (to === 'all' && !await confirmed(tr('askFirst.letItWork'), { yes: tr('askFirst.withoutAsking') }))) return;
    setBusy(true);
    try { await api.setSettings({ permission: to }); toast(tr('askFirst.nowSet', { level: levels().find((l) => l.id === to)!.name })); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return { now, busy, pick };
}

export function AskFirst() {
  const { now, busy, pick } = useLevel();
  if (!now) return null;
  return (
    <section className="plug-group">
      <h3 className="set-group-h" id="ask-first">{tr('askFirst.howClaudeCodeWorks')}</h3>
      <div className="acct-modes" role="radiogroup" aria-labelledby="ask-first">
        {levels().map((l) => (
          <label key={l.id} className={`acct-mode ${now === l.id ? 'on' : ''}`}>
            <input type="radio" name="ask-first" checked={now === l.id} disabled={busy} onChange={() => void pick(l.id)} />
            <span><span className="set-label">{l.name}</span><span className="set-hint">{l.about}</span></span>
          </label>
        ))}
      </div>
      <p className="set-hint ask-first-more">{tr('askFirst.countsAtOnce')}</p>
    </section>
  );
}

/** The same choice above the waiting cards, where the asking is felt. */
export function LevelMenu() {
  const { now, busy, pick } = useLevel();
  if (!now) return null;
  return (
    <select className="level-menu" value={now} disabled={busy} aria-label={tr('askFirst.howClaudeCodeWorks')} title={tr('askFirst.howClaudeCodeWorks')} onChange={(e) => void pick(e.target.value as PermissionLevel)}>
      {levels().map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select>
  );
}
