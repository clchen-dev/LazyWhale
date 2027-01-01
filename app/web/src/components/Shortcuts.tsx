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
  search: { label: () => tr('搜索和跳转', 'Search and jump'), hint: () => tr('在任何页面打开搜索，再按一次关闭。', 'Opens the search from any page; again closes it.') },
  talk: { label: () => tr('按住说话', 'Hold to talk'), hint: () => tr('按住开始录音，松开结束。可以单独使用右侧的 ⌥、⌘ 或 ⌃。', 'Hold it to record, let go to stop. The right ⌥, ⌘ or ⌃ may be used alone.') },
};
const IDS = Object.keys(WHAT) as ShortcutId[];

export const Keys = ({ keys }: { keys: string[] }) => <span className="keys">{keys.map((k, i) => <kbd key={i} className="key">{k}</kbd>)}</span>;

function why(id: ShortcutId, keys: string, reason: NonNullable<ReturnType<typeof refusal>>): string {
  const it = signs(keys).join(' ');
  if (reason === 'used') return tr(`${it} 已用于另一个快捷键。`, `${it} is already another shortcut here.`);
  if (reason === 'taken') return tr(`${it} 在系统、浏览器或终端中另有用途，请换一组。`, `${it} already does something on the Mac, in the browser or in the terminal. Try other keys.`);
  return HELD.includes(id) ? tr('请加上 ⌘、⌃ 或 ⌥，或者单独使用右侧的 ⌥、⌘ 或 ⌃。', 'Add ⌘, ⌃ or ⌥, or use the right ⌥, ⌘ or ⌃ alone.') : tr('请加上 ⌘、⌃ 或 ⌥，这样打字时不会误触。', 'Add ⌘, ⌃ or ⌥, so that typing never sets it off.');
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
      if (keys) take(keys); else if (keyOf(e) === null && !['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) setProblem(tr('这个键不能用作快捷键。', 'This key cannot be in a shortcut.'));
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
    <Row label={label} hint={<>{WHAT[id].hint()}<span className={`keys-say ${problem ? 'bad' : ''}`} role="status">{on ? problem ?? tr('按下新的快捷键。Esc 取消，删除键关闭此快捷键。', 'Press the new keys. Esc cancels, Delete turns the shortcut off.') : ''}</span></>}>
      {!on && all[id] !== SHORTCUTS[id] && <button type="button" className="btn sm quiet" onClick={() => void save(SHORTCUTS[id])}>{tr('恢复默认', 'Reset')}</button>}
      <button ref={btn} type="button" className={`keys-rec ${on ? 'on' : ''}`} aria-label={on ? tr(`${label}：正在录入`, `${label}: recording`) : tr(`${label}：${keys.join(' ') || '已关闭'}，点击更改`, `${label}: ${keys.join(' ') || 'off'}, click to change`)}
        onClick={() => setOn((v) => !v)}>
        {on ? (held.length ? <Keys keys={held} /> : tr('请按键…', 'Press keys…')) : keys.length ? <Keys keys={keys} /> : <span className="dim">{tr('已关闭', 'Off')}</span>}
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
      <h2 className="keys-h">{tr('固定按键', 'These stay as they are')}</h2>
      <div className="set-card">
        <Fixed label={tr('对话：发送', 'Conversation: send')}><Keys keys={['Enter']} /></Fixed>
        <Fixed label={tr('对话和终端：换行', 'Conversation and terminal: new line')}><Keys keys={['⇧', 'Enter']} /></Fixed>
        <Fixed label={tr('搜索：选择、打开', 'Search: choose, open')}><Keys keys={['↑', '↓', 'Enter']} /></Fixed>
        <Fixed label={tr('语音结果：插入、取消', 'Voice result: insert, cancel')}><Keys keys={['Enter', 'Esc']} /></Fixed>
        <Fixed label={tr('关闭菜单或窗口', 'Close a menu or a dialog')}><Keys keys={['Esc']} /></Fixed>
        {MAC && <Fixed label={tr('终端：选中文字、复制', 'Terminal: select text, copy')}><Keys keys={['⌥']} /> {tr('拖动', 'drag')}<span className="dim"> · </span><Keys keys={['⌘', 'C']} /></Fixed>}
      </div>
      {MAC && <p className="set-hint keys-note">{tr('单个字母在 LazyWhale 中不会触发任何功能。如果打字时按 F 会进入全屏，说明 Mac 认为 Fn（🌐）键一直按着：请反复按几下 Fn 键；如果没有恢复，退出会改动按键的应用，或重启电脑。',
        'A letter alone never does anything in LazyWhale. If F switches to full screen while you type, the Mac thinks the Fn (🌐) key is held down: tap Fn a few times; if that does not help, quit apps that change the keyboard, or restart the Mac.')}</p>}
    </>
  );
}

/** The talk key as the voice pages show it, with the way to change it. */
export function TalkKey() {
  const s = signs(useShortcuts().talk);
  return s.length ? <Keys keys={s} /> : <span className="dim small">{tr('已关闭', 'Off')}</span>;
}
