// Settings (settings.ts on the server) that stand where their work is shown: the memory page, This computer, the daily status.
import { useState } from 'react';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';

export const HINT = {
  heavyLimit: () => tr('settingsControls.howManyBuildsAnd'),
  memoryAuto: () => tr('settingsControls.whenOnLazywhaleWrites'),
};

/** Memory: notes written by LazyWhale itself (on), or each one confirmed by you (off). */
export function MemoryAuto({ on, compact = false }: { on: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      await api.setSettings({ memoryAuto: !on });
      toast(!on
        ? tr('settingsControls.memoryIsAutomaticLazywhale')
        : tr('settingsControls.memoryIsManualEvery'));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <label className="switch small" title={HINT.memoryAuto()}>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
      <span className={compact ? 'sr-only' : undefined}>{on ? tr('settingsControls.automaticOn') : tr('settingsControls.automaticOff')}</span>
    </label>
  );
}

/** How many builds and test runs go at once (app/server/src/plugins/heavy). Lowering it stops nothing that already runs. */
export function HeavyLimit({ value }: { value: number }) {
  const [busy, setBusy] = useState(false);
  const set = async (n: number) => {
    setBusy(true);
    try { await api.setSettings({ heavyLimit: n }); toast(tr('settingsControls.atMostBuildsOr', { n })); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <span className="stepper small" title={HINT.heavyLimit()}>
      <button type="button" className="btn sm" aria-label={tr('settingsControls.decrease')} disabled={busy || value <= 1} onClick={() => void set(value - 1)}>−</button>
      <b className="mono" aria-live="polite">{value}</b>
      <button type="button" className="btn sm" aria-label={tr('settingsControls.increase')} disabled={busy || value >= 4} onClick={() => void set(value + 1)}>+</button>
    </span>
  );
}

/** 每天的状态: the daily status on the LazyWhale page's Work stats tab, written every morning at the set hour for the day before (app/server/src/plugins/daily-status). */
export function DailyStatus({ on, hour }: { on: boolean; hour: number }) {
  const [busy, setBusy] = useState(false);
  const save = async (patch: { dailyStatus?: boolean; dailyStatusAt?: number }) => {
    setBusy(true);
    try { await api.setSettings(patch); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <span className="daily-status-ctl">
      <label className="switch small">
        <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void save({ dailyStatus: !on })} />
        <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
        <span className="sr-only">{on ? tr('settingsControls.dailyStatusOn') : tr('settingsControls.dailyStatusOff')}</span>
      </label>
      <select value={hour} disabled={busy || !on} aria-label={tr('settingsControls.timeOfDay')} onChange={(e) => void save({ dailyStatusAt: Number(e.target.value) })}>
        {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>)}
      </select>
    </span>
  );
}
