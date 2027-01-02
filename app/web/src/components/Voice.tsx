// The mic button and the voice panel (recording with a live waveform → recognizing → cleaning up → insert). The same two
// pieces sit on every text box and on the terminal tab; the logic is in lib/voice.ts.
import { taskWords } from '../lib/taskWords';
import { ENGINE_NAMES, type PhoneAccessState } from '@ws/shared';
import { useEffect, useMemo, useRef, useState, type TextareaHTMLAttributes } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { usePluginState } from '../queries';
import { tr } from '../lib/i18n';
import { openMicSettings } from '../lib/notify';
import { TALK_KEY, changedParts, insertAt, useVoice, useVoiceSnap, type VoiceController } from '../lib/voice';

const MicIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" />
  </svg>
);

/**
 * The page is open over plain http (a phone, through Remote access), where no browser gives a microphone. This turns the
 * https address on and moves there. Only one step is not LazyWhale's to do: the network's owner allows HTTPS once, on
 * Tailscale's own page. Nothing is turned on before a press here, since the Mac's name becomes public with it.
 */
function SecureAddress({ onClose }: { onClose: () => void }) {
  const [going, setGoing] = useState(false), [bad, setBad] = useState('');
  const { data: s, isError } = useQuery({ queryKey: ['plugin', 'lazywhale.tailscale'], queryFn: api.phoneAccess, refetchInterval: 3000, retry: false });
  const move = (x: PhoneAccessState) => {
    if (x.https.on && x.address?.startsWith('https:')) window.location.assign(x.address.replace(/\/$/, '') + window.location.pathname + window.location.search);
    else { setGoing(false); setBad(tr('voice.secureAddressDidNotStart')); }
  };
  const turnOn = () => { setBad(''); api.phoneHttps(true).then(move, (e) => { setGoing(false); setBad(errorText(e)); }); };
  // Pressed before HTTPS was allowed: it goes on by itself once it is.
  const able = !!s?.https.able, on = !!s?.https.on;
  const started = useRef(false);
  useEffect(() => {
    if (!s || started.current) return;
    if (on) { started.current = true; move(s); } else if (going && able) { started.current = true; turnOn(); }
  }, [s, on, able, going]);
  const close = <button type="button" className="btn sm quiet" onClick={onClose}>{tr('common.close')}</button>;
  if (isError || (s && s.mac !== 'ready')) return <><span className="small">{tr('voice.theMicrophoneNeedsHttps')}</span><span className="grow" />{close}</>;
  if (!s || on) return <><span className="dim small">{tr('voice.openingTheSecureAddress')}</span><span className="grow" />{close}</>;
  return (
    <>
      <span className="small">{going && able ? tr('voice.openingTheSecureAddress') : able ? tr('voice.turnOnTheMicrophone', { device: s.device ?? '' }) : going ? tr('voice.waitingForHttps') : tr('voice.allowHttpsOnce', { device: s.device ?? '' })}</span>
      {bad && <span className="bad small">{bad}</span>}
      <span className="grow" />{close}
      {able ? <button type="button" className="btn sm you" disabled={going} onClick={() => { started.current = true; setGoing(true); turnOn(); }}>{tr('voice.turnOn')}</button>
        : <a className="btn sm you" href="https://console.tailscale.com/admin/dns" target="_blank" rel="noopener noreferrer" onClick={() => setGoing(true)}>{tr('phoneAccess.openTheAdminPage')}</a>}
    </>
  );
}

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
  const title = missing ? tr('voice.voiceInputIsMissing', { missing: missing.join(tr('common.semicolon')) })
    : live ? (s.held && talk ? tr('voice.releaseToStop', { talk }) : tr('voice.stopRecording'))
    : !talk ? tr('voice.voiceInputClickTo')
    : tr('voice.voiceInputHoldTo', { talk });
  return (
    <button type="button" className={`btn mic ${live ? 'rec' : ''} ${label ? 'labelled' : ''}`} title={title} aria-label={title} aria-pressed={live}
      disabled={!!missing || busy} onClick={() => c.toggle()}>
      <MicIcon />{label && <span>{live ? tr('voice.stop') : tr('voice.voice')}</span>}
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
  return <textarea ref={ref} className="voice-edit" value={value} aria-label={tr('voice.correctTheRecognizedText')} spellCheck={false}
    onChange={(e) => c.setEdited(e.target.value)} />;
}

/** `overlay`: laid over the terminal instead of taking room in the layout. `hint`: one line under a ready result. */
export function VoicePanel({ c, overlay = false, hint }: { c: VoiceController; overlay?: boolean; hint?: string }) {
  const s = useVoiceSnap(c);
  if (s.state === 'idle') return null;
  const cancel = <button type="button" className="btn sm quiet" onClick={() => c.cancel()}>{tr('common.cancel')}<kbd>Esc</kbd></button>;
  // What the panel shows and Insert puts in, before any correction.
  const shown = s.state === 'ready' && s.useRaw ? s.raw : s.text;
  return (
    <div className={`voice-panel ${s.state} ${overlay ? 'overlay' : ''}`} role="status" aria-live="polite">
      {s.state === 'starting' && <><span className="dim">{tr('voice.openingTheMicrophone')}</span><span className="grow" />{cancel}</>}
      {s.state === 'recording' && (
        <>
          <span className="rec-dot" aria-hidden />
          <span className="mono">{mmss(s.seconds)}</span>
          <span className="wave" aria-hidden>{s.levels.map((l, i) => <i key={i} style={{ height: `${Math.round(3 + l * 19)}px` }} />)}</span>
          <span className="grow" />
{s.held && TALK_KEY()
            ? <span className="small">{tr('voice.releaseToStop', { talk: TALK_KEY() })}</span>
            : <button type="button" className="btn sm you" onClick={() => void c.stop()}>{tr('voice.done')}</button>}
          {cancel}
        </>
      )}
      {s.state === 'transcribing' && <><span className="spin" aria-hidden>◐</span><span>{tr('common.recognizing')}</span><span className="grow" />{cancel}</>}
      {(s.state === 'polishing' || s.state === 'ready') && (
        <>
          {s.state === 'ready' && s.edited != null
            ? <EditBox c={c} value={s.edited} />
            : <div className={`voice-text ${s.state === 'polishing' ? 'dim' : 'editable'}`}
                title={s.state === 'ready' ? tr('voice.clickToCorrectThe') : undefined}
                onClick={s.state === 'ready' ? () => c.setEdited(shown) : undefined}>
                {s.state === 'ready' && !s.useRaw && s.text !== s.raw ? <Changed from={s.raw} to={s.text} /> : shown}
              </div>}
          <div className="voice-row">
            {s.state === 'polishing' ? <span className="dim small"><span className="spin" aria-hidden>◐</span> {tr('voice.claudeIsCleaningIt')}</span>
              : s.note ? <span className="small you-ink">{taskWords(s.note ?? '')}</span>
              : !s.polished ? null
              : s.text === s.raw ? <span className="dim small">{tr('voice.clearAsHeardNothing')}</span>
              : <button type="button" className="plainbtn linky small" onClick={() => c.setUseRaw(!s.useRaw)}>{s.useRaw ? tr('voice.useTheCleanedUp') : tr('voice.showWhatWasHeard')}</button>}
            <span className="grow" />
            {s.state === 'polishing'
              ? <button type="button" className="btn sm" onClick={() => c.insert('raw')}>{tr('voice.useAsHeard')}</button>
              : <>
                  {s.edited == null && <button type="button" className="btn sm quiet" onClick={() => c.setEdited(shown)}>{tr('common.edit')}</button>}
                  <button type="button" className="btn sm you" onClick={() => c.insert()}>{tr('voice.insert')}<kbd>↵</kbd></button>
                  <button type="button" className="btn sm quiet" onClick={() => c.redo()}>{tr('voice.again')}</button>
                </>}
            {cancel}
          </div>
          {s.fallback && s.engine && <div className="voice-hint dim small">{tr('voice.anotherRecognizedThis', { name: ENGINE_NAMES[s.engine], fallback: s.fallback })}</div>}
          {hint && s.state === 'ready' && <div className="voice-hint dim small">{hint}</div>}
        </>
      )}
      {s.state === 'setup' && <SecureAddress onClose={() => c.cancel()} />}
      {s.state === 'error' && <>
        <span className="bad small">{taskWords(s.note ?? '')}</span><span className="grow" />
        {s.blocked && <>
          {openMicSettings && <button type="button" className="btn sm you" onClick={openMicSettings}>{tr('notifications.openSystemSettings')}</button>}
          <button type="button" className="btn sm" onClick={() => c.redo()}>{tr('common.tryAgain')}</button>
        </>}
        {s.canRetry && <button type="button" className="btn sm you" title={tr('voice.recognizeTheSameRecording')} onClick={() => c.retry()}>{tr('common.retry')}</button>}
        <button type="button" className="btn sm quiet" onClick={() => c.cancel()}>{tr('common.close')}</button>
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
