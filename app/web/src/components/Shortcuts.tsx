// Settings → Shortcuts: every key that does something in LazyWhale. The ones above can be recorded anew, the way a Mac
// does it (click, press the new keys); the others are what Enter and Esc do everywhere, and stay.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { HELD, SHORTCUTS, SOLO, keyOf, plain, refusal, written, type ShortcutId } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { MAC, setRecording, setShortcuts, signs, useShortcuts } from '../lib/shortcuts';
import { Row } from './SettingsRow';

const WHAT: Record<ShortcutId, { label: () => string; hint: () => string }> = {
  search: { label: () => tr('shortcuts.searchAndJump'), hint: () => tr('shortcuts.opensTheSearchFrom') },
  talk: { label: () => tr('common.holdToTalk'), hint: () => tr('shortcuts.holdItToRecord') },
};
const IDS = Object.keys(WHAT) as ShortcutId[];

export const Keys = ({ keys }: { keys: string[] }) => <span className="keys">{keys.map((k, i) => <kbd key={i} className="key">{k}</kbd>)}</span>;

function why(id: ShortcutId, keys: string, reason: NonNullable<ReturnType<typeof refusal>>): string {
  const it = signs(keys).join(' ');
  if (reason === 'used') return tr('shortcuts.isAlreadyAnotherShortcut', { keys: it });
  if (reason === 'taken') return tr('shortcuts.alreadyDoesSomethingOn', { keys: it });
  return HELD.includes(id) ? tr('shortcuts.addOrOrUse') : tr('shortcuts.addOrSoThat');
}

function Recorder({ id }: { id: ShortcutId }) {
  const all = useShortcuts();
  const [on, setOn] = useState(false);
  const [held, setHeld] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const save = async (keys: string) => {
    setOn(false);
    // The default is stored as such, so "Reset" goes away.
    const next = plain(keys, MAC) === plain(SHORTCUTS[id], MAC) ? SHORTCUTS[id] : keys, before = all[id];
    setShortcuts({ ...all, [id]: next });
    try { await api.setSettings({ shortcuts: { [id]: next } }); } catch (e) { setShortcuts({ ...all, [id]: before }); toast(errorText(e), true); }
  };
  const live = useRef({ all, save });
  useEffect(() => { live.current = { all, save }; });
  useEffect(() => {
    if (!on) return;
    setRecording(true);
    setProblem(null);
    /** One of SOLO is down with nothing else pressed yet: let go like that, it is the key. */
    let solo = '';
    const take = (keys: string) => {
      const reason = refusal(id, keys, live.current.all, MAC);
      if (reason) setProblem(why(id, keys, reason)); else void live.current.save(keys);
    };
    const mods = (e: KeyboardEvent) => setHeld(signs([e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', 'A'].filter(Boolean).join('+')).slice(0, -1));
    const stop = () => setOn(false);
    const onDown = (e: KeyboardEvent) => {
      const bare = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
      // Tab goes on to the next control, as everywhere.
      if (e.key === 'Tab') { stop(); return; }
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      if (bare && e.key === 'Escape') { stop(); return; }
      if (bare && (e.key === 'Backspace' || e.key === 'Delete')) { void live.current.save(''); return; }
      mods(e);
      const keys = written(e);
      solo = !keys && SOLO.includes(e.code) && [e.ctrlKey, e.altKey, e.shiftKey, e.metaKey].filter(Boolean).length === 1 ? e.code : '';
      if (keys) take(keys); else if (keyOf(e) === null && !['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) setProblem(tr('shortcuts.thisKeyCannotBe'));
    };
    const onUp = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopImmediatePropagation();
      mods(e);
      if (solo && e.code === solo) take(solo);
      solo = '';
    };
    const away = (e: MouseEvent) => { if (!btn.current?.contains(e.target as Node)) stop(); };
    window.addEventListener('keydown', onDown, true); window.addEventListener('keyup', onUp, true);
    window.addEventListener('mousedown', away, true); window.addEventListener('blur', stop);
    return () => {
      setRecording(false); setHeld([]);
      window.removeEventListener('keydown', onDown, true); window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('mousedown', away, true); window.removeEventListener('blur', stop);
    };
  }, [on, id]);
  const keys = signs(all[id]), label = WHAT[id].label();
  return (
    <Row label={label} hint={<>{WHAT[id].hint()}<span className={`keys-say ${problem ? 'bad' : ''}`} role="status">{on ? problem ?? tr('shortcuts.pressTheNewKeys') : ''}</span></>}>
      {!on && all[id] !== SHORTCUTS[id] && <button type="button" className="btn sm quiet" onClick={() => void save(SHORTCUTS[id])}>{tr('shortcuts.reset')}</button>}
      <button ref={btn} type="button" className={`keys-rec ${on ? 'on' : ''}`} aria-label={on ? tr('shortcuts.recording', { label }) : tr('shortcuts.otherClickToChange', { label, keys: keys.join(' '), hasKeys: !!(keys.join(' ')) })}
        onClick={() => setOn((v) => !v)}>
        {on ? (held.length ? <Keys keys={held} /> : tr('shortcuts.pressKeys')) : keys.length ? <Keys keys={keys} /> : <span className="dim">{tr('common.off')}</span>}
      </button>
    </Row>
  );
}

const Fixed = ({ label, children }: { label: string; children: ReactNode }) => <div className="keys-fixed"><span>{label}</span><span>{children}</span></div>;

export function ShortcutsPage() {
  useShortcuts();
  return (
    <>
      <div className="set-card">{IDS.map((id) => <Recorder key={id} id={id} />)}</div>
      <h2 className="keys-h">{tr('shortcuts.theseStayAsThey')}</h2>
      <div className="set-card">
        <Fixed label={tr('shortcuts.conversationSend')}><Keys keys={['Enter']} /></Fixed>
        <Fixed label={tr('shortcuts.conversationAndTerminalNew')}><Keys keys={['⇧', 'Enter']} /></Fixed>
        <Fixed label={tr('shortcuts.searchChooseOpen')}><Keys keys={['↑', '↓', 'Enter']} /></Fixed>
        <Fixed label={tr('shortcuts.voiceResultInsertCancel')}><Keys keys={['Enter', 'Esc']} /></Fixed>
        <Fixed label={tr('shortcuts.closeAMenuOr')}><Keys keys={['Esc']} /></Fixed>
        {MAC && <Fixed label={tr('shortcuts.terminalSelectTextCopy')}><Keys keys={['⌥']} /> {tr('shortcuts.drag')}<span className="dim"> · </span><Keys keys={['⌘', 'C']} /></Fixed>}
      </div>
      {MAC && <p className="set-hint keys-note">{tr('shortcuts.aLetterAloneNever')}</p>}
    </>
  );
}

/** The talk key as the voice pages show it, with the way to change it. */
export function TalkKey() {
  const s = signs(useShortcuts().talk);
  return s.length ? <Keys keys={s} /> : <span className="dim small">{tr('common.off')}</span>;
}
