// The mic button and the voice panel (recording with a live waveform → recognizing → cleaning up → insert). The same two
// pieces sit on every text box and on the terminal tab; the logic is in lib/voice.ts.
import { taskWords } from '../lib/taskWords';
import { useEffect, useMemo, useRef, type TextareaHTMLAttributes } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { usePluginState } from '../queries';
import { tr } from '../lib/i18n';
import { TALK_KEY, changedParts, insertAt, useVoice, useVoiceSnap, type VoiceController } from '../lib/voice';
import { shortcuts, signs } from '../lib/shortcuts';

const MicIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" />
  </svg>
);

const useVoiceStatus = () => useQuery({ queryKey: ['plugin', 'lazywhale.voice', 'status'], queryFn: api.voiceStatus, staleTime: 5 * 60_000 }).data;

/** `label`: show a word next to the icon (the terminal tab bar); text boxes show the icon only. */
export function VoiceButton({ c, label = false }: { c: VoiceController; label?: boolean }) {
  const s = useVoiceSnap(c);
  const status = useVoiceStatus();
  // The voice plugin off (or failed to start): a recording could only fail.
  const plugin = usePluginState('lazywhale.voice');
  if ((status && !status.enabled) || plugin === 'off' || plugin === 'failed') return null;
  const missing = status && !status.ready && !status.downloads ? status.missing : null;
  const live = s.state === 'recording' || s.state === 'starting';
  const busy = s.state === 'transcribing' || s.state === 'polishing';
  const talk = TALK_KEY();
  const title = missing ? tr(`语音输入还缺少：${missing.join('；')}`, `Voice input is missing: ${missing.join('; ')}`)
    : live ? (talk ? tr(`结束录音（松开${talk}，或点一下）`, `Stop recording (let go of ${talk}, or click)`) : tr('结束录音', 'Stop recording'))
    : !talk ? tr('语音输入（点这个按钮开始和结束）', 'Voice input (click to start and to stop)')
    : tr(`语音输入（按住${talk}说话、松开结束，或点这个按钮）`, `Voice input (hold ${talk} to talk and let go to stop, or click this button)`);
  return (
    <button type="button" className={`btn mic ${live ? 'rec' : ''} ${label ? 'labelled' : ''}`} title={title} aria-label={title} aria-pressed={live}
      disabled={!!missing || busy} onClick={() => c.toggle()}>
      <MicIcon />{label && <span>{live ? tr('已结束', 'Stop') : tr('语音', 'Voice')}</span>}
    </button>
  );
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Marks the words the cleanup changed; spacing and punctuation changes (， for ,) are left unmarked, they are only noise. */
function Changed({ from, to }: { from: string; to: string }) {
  const parts = useMemo(() => changedParts(from, to), [from, to]);
  return <>{parts.map((p, i) => (p.changed && /[\p{L}\p{N}]/u.test(p.text) ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

/**
 * The recognized text, made editable to correct a word before it goes in. Enter inserts it (the panel's keys, lib/voice.ts),
 * Shift+Enter starts a new line, Esc drops the result. Focus lands at the end of the text.
 */
function EditBox({ c, value }: { c: VoiceController; value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  return <textarea ref={ref} className="voice-edit" value={value} aria-label={tr('修改识别结果', 'Correct the recognized text')} spellCheck={false}
    onChange={(e) => c.setEdited(e.target.value)} />;
}

/** `overlay`: laid over the terminal instead of taking room in the layout. `hint`: one line under a ready result. */
export function VoicePanel({ c, overlay = false, hint }: { c: VoiceController; overlay?: boolean; hint?: string }) {
  const s = useVoiceSnap(c);
  if (s.state === 'idle') return null;
  const cancel = <button type="button" className="btn sm quiet" onClick={() => c.cancel()}>{tr('取消', 'Cancel')}<kbd>Esc</kbd></button>;
  // What the panel shows and Insert puts in, before any correction.
  const shown = s.state === 'ready' && s.useRaw ? s.raw : s.text;
  return (
    <div className={`voice-panel ${s.state} ${overlay ? 'overlay' : ''}`} role="status" aria-live="polite">
      {s.state === 'starting' && <><span className="dim">{tr('正在打开麦克风…', 'Opening the microphone…')}</span><span className="grow" />{cancel}</>}
      {s.state === 'recording' && (
        <>
          <span className="rec-dot" aria-hidden />
          <span className="mono">{mmss(s.seconds)}</span>
          <span className="wave" aria-hidden>{s.levels.map((l, i) => <i key={i} style={{ height: `${Math.round(3 + l * 19)}px` }} />)}</span>
          <span className="grow" />
          <button type="button" className="btn sm you" onClick={() => void c.stop()}>{tr('说完了', 'Done')}{signs(shortcuts().talk).length > 0 && <kbd>{signs(shortcuts().talk).join(' ')}</kbd>}</button>
          {cancel}
        </>
      )}
      {s.state === 'transcribing' && <><span className="spin" aria-hidden>◐</span><span>{tr('识别中…', 'Recognizing…')}</span><span className="grow" />{cancel}</>}
      {(s.state === 'polishing' || s.state === 'ready') && (
        <>
          {s.state === 'ready' && s.edited != null
            ? <EditBox c={c} value={s.edited} />
            : <div className={`voice-text ${s.state === 'polishing' ? 'dim' : 'editable'}`}
                title={s.state === 'ready' ? tr('点击修改文字', 'Click to correct the words') : undefined}
                onClick={s.state === 'ready' ? () => c.setEdited(shown) : undefined}>
                {s.state === 'ready' && !s.useRaw && s.text !== s.raw ? <Changed from={s.raw} to={s.text} /> : shown}
              </div>}
          <div className="voice-row">
            {s.state === 'polishing' ? <span className="dim small"><span className="spin" aria-hidden>◐</span> {tr('Claude 正在优化…', 'Claude is cleaning it up…')}</span>
              : s.note ? <span className="small you-ink">{taskWords(s.note ?? '')}</span>
              : !s.polished ? null
              : s.text === s.raw ? <span className="dim small">{tr('原文已经很清楚，无需修改', 'Clear as heard; nothing changed')}</span>
              : <button type="button" className="plainbtn linky small" onClick={() => c.setUseRaw(!s.useRaw)}>{s.useRaw ? tr('使用优化后的文字', 'Use the cleaned-up text') : tr('查看原文', 'Show what was heard')}</button>}
            <span className="grow" />
            {s.state === 'polishing'
              ? <button type="button" className="btn sm" onClick={() => c.insert('raw')}>{tr('使用原文', 'Use as heard')}</button>
              : <>
                  {s.edited == null && <button type="button" className="btn sm quiet" onClick={() => c.setEdited(shown)}>{tr('修改', 'Edit')}</button>}
                  <button type="button" className="btn sm you" onClick={() => c.insert()}>{tr('插入', 'Insert')}<kbd>↵</kbd></button>
                  <button type="button" className="btn sm quiet" onClick={() => c.redo()}>{tr('重录', 'Again')}</button>
                </>}
            {cancel}
          </div>
          {s.fallback && <div className="voice-hint dim small">{tr(`由 Whisper 识别：${s.fallback}`, `Whisper recognized this: ${s.fallback}`)}</div>}
          {hint && s.state === 'ready' && <div className="voice-hint dim small">{hint}</div>}
        </>
      )}
      {s.state === 'error' && <>
        <span className="bad small">{taskWords(s.note ?? '')}</span><span className="grow" />
        {s.canRetry && <button type="button" className="btn sm you" title={tr('重新识别同一段录音（录音保存在这台 Mac 上）', 'Recognize the same recording again (it is kept on this Mac)')} onClick={() => c.retry()}>{tr('重试', 'Retry')}</button>}
        <button type="button" className="btn sm quiet" onClick={() => c.cancel()}>{tr('关闭', 'Close')}</button>
      </>}
    </div>
  );
}

/**
 * A controlled textarea with the mic in its top-right corner and the voice panel under it (the edit box on an action
 * card). `draft`: the box's name; voice text that is ready after the box went away goes into that draft (lib/drafts.ts).
 */
export function VoiceTextarea({ draft, value, onChange, ...rest }: { draft: string; value: string; onChange: (v: string) => void } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const voice = useVoice('draft', draft, box, (add) => {
    const { next, caret } = insertAt(ref.current, value, add);
    onChange(next);
    requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(caret, caret); } });
  });
  return (
    <div className="voice-field" ref={box}>
      <textarea ref={ref} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
      <span className="voice-field-mic"><VoiceButton c={voice} /></span>
      <VoicePanel c={voice} />
    </div>
  );
}
