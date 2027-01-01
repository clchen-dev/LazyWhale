// Settings → General → UI style: one card per style (app/server/src/themes.ts), each with a small preview of its light and
// dark look drawn from its own colors. Picking one swaps the page's stylesheet at once (lib/uiTheme.ts).
import { useState } from 'react';
import type { UiThemeInfo } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { useUiThemes } from '../lib/uiTheme';

/** A few rows of a page, drawn in a style's colors. */
function Preview({ p, dark }: { p: Record<string, string>; dark: boolean }) {
  // The board as the style draws it: its background, and rows flat or as cards with a colored left edge.
  const edge = p['--row-accent-w'] && p['--row-accent-w'] !== '0px' ? p['--row-accent-w'] : null;
  const row = (accent: string, w: string, label: string) => (
    <span className="uip-row" style={{ background: p['--row-bg'] === 'transparent' ? 'transparent' : p['--row-bg'] ?? p['--panel'], borderColor: p['--row-line'] === 'transparent' ? 'transparent' : p['--row-line'] ?? p['--line'],
      borderLeft: edge ? `${edge} solid ${accent}` : '1px solid transparent', borderRadius: edge ? `0 ${p['--r-box']} ${p['--r-box']} 0` : p['--r-box'] }}>
      <i style={{ background: accent }} /><span style={{ width: w, background: p['--fg'] }} title={label} />
    </span>
  );
  return (
    <span className="ui-preview" style={{ background: p['--board-bg'] && p['--board-bg'] !== 'transparent' ? p['--board-bg'] : p['--bg'], color: p['--fg'] }} aria-label={dark ? tr('深色', 'Dark') : tr('浅色', 'Light')}>
      {row(p['--work'] ?? '#2f6fd6', '62%', 'running')}
      {row(p['--you'] ?? '#b26b00', '48%', 'waiting on you')}
      <span className="uip-chips">
        {[p['--work-bg'], p['--you-bg'], p['--panel2']].map((c, i) => <i key={i} style={{ background: c, borderRadius: p['--r-chip'] }} />)}
      </span>
    </span>
  );
}

export function UiThemePicker() {
  const q = useUiThemes();
  const [busy, setBusy] = useState(false);
  const v = q.data;
  if (!v) return <span className="dim small">{q.error ? errorText(q.error) : tr('读取中…', 'Loading…')}</span>;
  const pick = async (t: UiThemeInfo) => {
    setBusy(true);
    try { await api.setSettings({ uiTheme: t.id }); void q.refetch(); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <div className="theme-cards ui-cards" role="radiogroup" aria-label={tr('界面风格', 'UI style')}>
      {v.themes.map((t) => {
        const on = v.current === t.id;
        return (
          <button key={t.id} type="button" role="radio" aria-checked={on} disabled={busy || !!t.problem} className={`theme-card ${on ? 'on' : ''}`} onClick={() => void pick(t)} title={t.problem ?? t.description}>
            <span className="theme-previews"><Preview p={t.preview.light} dark={false} /><Preview p={t.preview.dark} dark /></span>
            <span className="theme-name">{t.name}{on ? <span className="chip work">{tr('使用中', 'In use')}</span> : t.source === 'yours' ? <span className="chip off">{tr('自定义', 'Yours')}</span> : null}</span>
            <span className={`ui-desc small ${t.problem ? 'bad' : 'dim'}`}>{t.problem ? tr(`无法使用：${t.problem}`, `Cannot be used: ${t.problem}`) : t.description}</span>
          </button>
        );
      })}
    </div>
  );
}
