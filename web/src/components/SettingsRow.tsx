// What a settings page is built from: a row (the name and what it does on the left, the control on the right), a switch,
// a value that is only shown. Used by routes/Settings.tsx and routes/PluginSettings.tsx.
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { toast } from '../store';
import { copyText } from '../lib/clipboard';
import { home } from '../lib/format';
import { tr } from '../lib/i18n';

/** One setting. `stacked`: the control goes under the text (it needs the width, like the color cards). */
export function Row({ label, hint, stacked = false, children }: { label: ReactNode; hint?: ReactNode; stacked?: boolean; children?: ReactNode }) {
  return (
    <div className={`set-row ${stacked ? 'stacked' : ''}`}>
      <div className="set-l"><div className="set-label">{label}</div>{hint && <div className="set-hint">{hint}</div>}</div>
      <div className="set-c">{children}</div>
    </div>
  );
}

/** On or off. `label` is read out, not shown: the row beside it says what it is. */
export function Switch({ on, label, disabled = false, onFlip }: { on: boolean; label: string; disabled?: boolean; onFlip: (on: boolean) => void }) {
  return (
    <label className="switch small">
      <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={() => onFlip(!on)} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
      <span className="sr-only">{label}</span>
    </label>
  );
}

/** A value from lazywhale.config.json or the machine: shown as it is, with a copy button for paths. */
export function Value({ text, copy = false }: { text: string; copy?: boolean }) {
  return (
    <>
      <code className="set-val">{text}</code>
      {copy && <button type="button" className="btn sm quiet" onClick={async () => toast((await copyText(text)) ? tr('已复制', 'Copied') : tr('复制失败', 'Copy failed'))}>{tr('复制', 'Copy')}</button>}
    </>
  );
}

export const useAbout = () => useQuery({ queryKey: ['about'], queryFn: api.about, staleTime: 5 * 60_000 }).data;

/**
 * Where a read-only value is changed: its plugin's own file when there is one (plugins/signals.json for signals.*),
 * else the general settings file (docs/CONFIG.md).
 */
export function InConfig({ keyName }: { keyName: string }) {
  const about = useAbout();
  const section = keyName.split(/[./ ]/)[0]!;
  const file = about ? about.pluginFiles[section] ?? about.configFile : null;
  const key = about?.pluginFiles[section] ? keyName.replace(/(^|\/ )([a-z]+)\./g, '$1') : keyName;
  return <>{tr('在 ', 'Change it in ')}<code>{file ? home(file) : 'lazywhale.json'}</code>{tr(` 的 ${key} 中修改，改完后重启 LazyWhale。`, ` under ${key}, then restart LazyWhale.`)}</>;
}
