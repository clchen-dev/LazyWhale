// Picks the terminal's color scheme (settings.termTheme): cards with a preview of each scheme, on the Settings page.
import { useState } from 'react';
import { TERM_THEMES, type TermTheme } from '@ws/shared';
import { api, errorText } from '../api';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { resolveTermTheme, TERM_THEME_LABEL, type TermLook } from '../lib/termTheme';
import { useCurrentUiTheme } from '../lib/uiTheme';

function useTermThemeSetting() {
  const { data } = useSnapshot();
  const [busy, setBusy] = useState(false);
  const value: TermTheme = data?.settings?.termTheme ?? 'ui';
  const set = async (termTheme: TermTheme) => {
    setBusy(true);
    try { await api.setSettings({ termTheme }); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return { value, busy, set };
}

export const TERM_THEME_HINT = () => tr('「跟随界面风格」使用界面风格自带的终端配色，浅色和深色随页面切换。Solarized 与 iTerm 中的一致；「自动」随系统的浅色 / 深色模式切换。已打开的终端会立即生效。', '"Follow the UI style" uses the UI style\'s own terminal colors, light or dark with the page. Solarized is the same as in iTerm; "auto" follows the system light or dark mode. An open terminal switches at once.');

/** A few lines drawn the way the terminal would draw them in this scheme. */
function Preview({ look }: { look: TermLook }) {
  const t = look.theme;
  return (
    <span className="theme-preview" style={{ background: t.background, color: t.foreground }} aria-hidden>
      <span><span style={{ color: t.blue }}>❯</span> review PR #3324</span>
      <span style={{ color: t.green }}>✓ 3 files changed</span>
      <span className="tp-dots">{[t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan].map((c, i) => <i key={i} style={{ background: c }} />)}</span>
    </span>
  );
}

/** The schemes as cards, each with a preview ("auto" shows its light and dark halves). */
export function TermThemeCards() {
  const { value, busy, set } = useTermThemeSetting();
  const ui = useCurrentUiTheme();
  return (
    <div className="theme-cards" role="radiogroup" aria-label={tr('终端配色', 'Terminal colors')}>
      {TERM_THEMES.map((t) => (
        <button key={t} type="button" role="radio" aria-checked={value === t} disabled={busy} className={`theme-card ${value === t ? 'on' : ''}`} onClick={() => void set(t)}>
          <span className="theme-previews">
            {t === 'solarized' || t === 'ui' ? [false, true].map((dark) => <Preview key={String(dark)} look={resolveTermTheme(t, dark, ui?.terminal)} />) : <Preview look={resolveTermTheme(t, false)} />}
          </span>
          <span className="theme-name">{TERM_THEME_LABEL[t]()}{value === t && <span className="chip work">{tr('使用中', 'In use')}</span>}</span>
        </button>
      ))}
    </div>
  );
}
