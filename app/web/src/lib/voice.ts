// Voice input for the chat and reply boxes, the action card's edit box, and the terminal. One controller per input: record in the browser, the server turns
// it into text (the recognizer picked in Settings, on this Mac), and one short Claude call cleans it up when that is on in Settings
// (plugins/voice/src/voice.ts). Nothing is
// typed for the user until they press 插入 / Enter. Holding the talk key (Settings → Shortcuts) works anywhere; the mic button starts and
// stops with a click. Only one recording runs at a time.
//
// A controller belongs to its box's key (lib/drafts.ts), not to the component on screen, so it outlives a tab switch,
// another task or a closed card: when the box goes away, a recording still running is stopped and recognized, a
// recognition still running goes on (its request is not dropped, so the server does not stop it), and the text, once
// ready, goes into the box's draft, where the box shows it when it comes back. Only Cancel throws a recording away.
import { taskOfPath } from './taskPath';
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type RefObject } from 'react';
import { keyOf, type VoiceEngine, type VoiceStatus, type VoiceTarget } from '@ws/shared';
import { api, ApiError, errorText } from '../api';
import { toast } from '../store';
import { getDraft, setDraft } from './drafts';
import { tr } from './i18n';
import { microphone, permission } from './microphone';
import { isLetGo, isShortcut, keyWords } from './shortcuts';
import { composing } from './composing';
import { toWav } from './wav';

export type VoiceState = 'idle' | 'setup' | 'starting' | 'recording' | 'transcribing' | 'polishing' | 'ready' | 'error';
export interface VoiceSnap {
  state: VoiceState;
  /** The talk key is held down: letting go of it ends the recording. */
  held: boolean;
  seconds: number;
  /** The last BARS loudness readings, 0..1, oldest first. */
  levels: number[];
  /** What the recognizer heard. */
  raw: string;
  /** The cleaned-up text (the raw text while cleaning runs, or when it failed). */
  text: string;
  /** Show and insert the raw text instead of the cleaned-up one. */
  useRaw: boolean;
  /** Your correction of the shown text, typed in the panel; inserted instead of it. null: not edited. */
  edited: string | null;
  /** Why the text is raw, or what went wrong. */
  note: string | null;
  /** Whether the Claude cleanup ran on it (Settings turns it on). */
  polished: boolean;
  /** Why whisper recognized it although Qwen3-ASR is picked; null when the picked recognizer did. */
  fallback: string | null;
  /** The recognizer that did it. */
  engine: VoiceEngine | null;
  /** An error with the recording still at hand: Retry recognizes it again (the server kept it, or the page still has it). */
  canRetry: boolean;
  /** macOS does not give the app the microphone: the panel leads to where that is changed, and stays until it is closed. */
  blocked: boolean;
}

const BARS = 32;
const MAX_SECONDS = 300;
/** A recording whose loudest moment stays below this (RMS) is silence: nothing is sent. */
const SILENT = 0.012;
const IDLE: VoiceSnap = { state: 'idle', held: false, seconds: 0, levels: Array(BARS).fill(0), raw: '', text: '', useRaw: false, edited: null, note: null, fallback: null, engine: null, polished: false, canRetry: false, blocked: false };

/** The task the page shows (/task/<id>): the server uses its title and goal as context. */
const pageTask = () => taskOfPath(window.location.pathname);

const refused = (e: unknown) => ['NotAllowedError', 'SecurityError'].includes((e as { name?: string })?.name ?? '');
function micError(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (refused(e)) return tr(microphone ? 'voice.captureDenied' : 'voice.theBrowserBlockedThe');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return tr('voice.noMicrophoneFound');
  if (name === 'NotReadableError') return tr('voice.anotherAppIsHolding');
  return tr('voice.couldNotOpenThe', { error: errorText(e) });
}

/** `hidden`: the page was in the background at some point, when the meter runs too rarely to judge silence. */
interface Rec { stream: MediaStream; recorder: MediaRecorder; ctx: AudioContext; chunks: Blob[]; peak: number; hidden: boolean; started: number; timer: ReturnType<typeof setInterval>; levels: number[] }

/** The controller showing a recording or result, which Esc, Enter and the talk key act on. */
let active: VoiceController | null = null;

/** Any controller's state changed: the pet listens while you record anywhere on the page. */
const anySubs = new Set<() => void>();
export const subscribeAnyVoice = (f: () => void) => { anySubs.add(f); return () => { anySubs.delete(f); }; };
/** Whether the microphone is on (starting or recording) in any box. */
export const anyVoiceRecording = () => { const st = active?.get().state; return st === 'starting' || st === 'recording'; };

// Whether the server has voice input on and its tools in place; read when keys are installed and again at most once a minute.
let status: VoiceStatus | null = null;
let statusAt = 0;
const pluginDown = () => api.plugins().then((l) => l.some((p) => p.id === 'lazywhale.voice' && p.state !== 'running'), () => false);
async function readStatus(): Promise<VoiceStatus | null> {
  if (status && Date.now() - statusAt < 60_000) return status;
  try { status = await api.voiceStatus(); statusAt = Date.now(); } catch (e) {
    // The voice plugin is off or could not start, so voice input is off. Otherwise the server is down, or the plugin is just starting: the upload will say so.
    if (e instanceof ApiError && (e.status === 404 || (e.status === 503 && await pluginDown()))) { status = { enabled: false, ready: false, polish: false, missing: [], model: '', lang: '', polishModel: '', vad: false, better: null, downloads: false, engine: 'whisper', models: [] }; statusAt = Date.now(); }
  }
  return status;
}

export class VoiceController {
  private attempt = 0;
  private snap: VoiceSnap = IDLE;
  private subs = new Set<() => void>();
  private rec: Rec | null = null;
  private abort: AbortController | null = null;
  private errTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last recording, kept until its text is in or dropped: Retry sends it again. `id`: the server saved it. */
  private audio: { blob: Blob; task: string | null; id: string | null } | null = null;
  /** Puts text into the input this controller belongs to (false: it could not, keep the result); replaced on every render of its owner, null while no box shows it. */
  insertFn: ((text: string) => boolean | void) | null = null;
  /** How many boxes on the page show this controller now. */
  private mounts = 0;
  /** The task the page showed when the recording started: the server's context for it, wherever the page is by the time it is sent. */
  private task: string | null = null;

  /** `key`: the box (lib/drafts.ts). `draft`: text that is ready while no box shows it goes into that box's draft (not for the terminal). */
  constructor(readonly target: VoiceTarget, readonly key: string, private readonly draft: boolean) {}

  /** A box showing this controller appeared. */
  attach() { this.mounts++; if (!controllers.has(this.key)) controllers.set(this.key, this); }

  /**
   * A box showing it went away. Once none is left (checked a moment later, so a box that is only re-made keeps its
   * recording): a recording still running stops and is recognized; a ready result goes into the box's draft.
   */
  detach() {
    this.mounts = Math.max(0, this.mounts - 1);
    if (this.mounts) return;
    this.insertFn = null;
    setTimeout(() => {
      if (this.mounts) return;
      const st = this.snap.state;
      if (st === 'starting') this.cancel();
      else if (st === 'recording') void this.stop();
      else if (st === 'ready') this.deliver();
      this.forget();
    }, 0);
  }

  /** Whether a box on the page shows this controller. */
  shown = () => this.mounts > 0;

  /** A result that is ready while no box shows it goes into the box's draft (the terminal keeps it in its panel). */
  private deliver() {
    if (this.mounts || !this.draft || this.snap.state !== 'ready') return;
    if (this.insert()) toast(tr('voice.yourDictationIsReady'));
  }

  /** An idle controller no box shows is dropped from the list; the next box with its key makes a new one. */
  private forget() {
    if (!this.mounts && this.snap.state === 'idle' && controllers.get(this.key) === this) controllers.delete(this.key);
  }

  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  get = () => this.snap;
  private set(p: Partial<VoiceSnap>) { this.snap = { ...this.snap, ...p }; for (const f of this.subs) f(); for (const f of anySubs) f(); }

  /** The mic button and the talk key: start; stop and recognize; or, with a result waiting, insert it and record more. */
  toggle = () => {
    const s = this.snap.state;
    if (s === 'idle' || s === 'error' || s === 'setup') void this.start();
    else if (s === 'starting') this.cancel();
    else if (s === 'recording') void this.stop();
    else if (s === 'ready' && this.insert()) void this.start();
  };

  /** The same with the talk key, which stays down while you talk. */
  hold = () => { this.toggle(); if (this.snap.state === 'starting') this.set({ held: true }); };

  setUseRaw = (useRaw: boolean) => this.set({ useRaw, edited: null });
  /** The text as you corrected it in the panel (a ready result only); null goes back to the recognized text. */
  setEdited = (edited: string | null) => { if (this.snap.state === 'ready') this.set({ edited }); };

  async start() {
    // One microphone: another recording ends and is recognized. A result waiting in another box stays there.
    const other = active !== this ? active : null;
    if (other && other.get().state === 'starting') other.cancel();
    else if (other?.get().state === 'recording') void other.stop(); // what was said there goes into its own box
    active = this;
    clearTimeout(this.errTimer);
    this.abort?.abort();
    this.task = pageTask();
    this.set({ ...IDLE, state: 'starting' });
    // A browser gives the microphone only to https and localhost: the panel sets that address up and goes there.
    if (!window.isSecureContext) { this.release(); return this.set({ ...IDLE, state: 'setup' }); }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return this.fail(tr('voice.thisPageCannotReach'));
    // Made before the permission prompt, while the click still counts as a user gesture; made after, it can start suspended.
    const attempt = ++this.attempt;
    const stopped = () => attempt !== this.attempt || this.snap.state !== 'starting' || active !== this;
    const ctx = new AudioContext();
    const access = await permission(microphone);
    if (stopped()) { void ctx.close(); return; }
    if (access !== 'web' && access !== 'granted') {
      void ctx.close();
      if (access === 'denied') return this.fail(tr('whaleDesktop' in window ? 'voice.petDenied' : 'voice.macosBlocksTheMicrophone'), true);
      return this.fail(tr(access === 'restricted' ? 'voice.micRestricted' : 'voice.micUnavailable'));
    }
    const st = await readStatus();
    if (stopped()) { void ctx.close(); return; }
    if (st && !st.ready) {
      void ctx.close();
      // The model LazyWhale downloads by itself: this press starts it, unless it failed a moment ago, and the next one reads its state again.
      if (st.downloads) {
        statusAt = 0;
        const it = st.models.find((m) => m.id === st.engine)!;
        const { state, percent, error } = (await api.voiceWarm().catch(() => null))?.install ?? it.install;
        if (stopped()) return;
        if (state === 'failed') return this.fail(tr('voice.theSpeechModelDownload', { error }));
        if (it.install.state === 'running') return this.fail(tr('voice.theSpeechModelIs', { percent }));
        return this.fail(tr('voice.lazywhaleIsDownloadingThe', { size: it.size }));
      }
      return this.fail(st.enabled ? tr('voice.voiceInputIsMissing', { missing: st.missing.join(tr('common.semicolon')) }) : tr('voice.voiceInputIsOff'));
    }
    void api.voiceWarm().catch(() => undefined);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch (e) {
      void ctx.close();
      if (!stopped()) return this.fail(micError(e), !!microphone && !microphone.ask && refused(e));
      return;
    }
    if (stopped()) { stream.getTracks().forEach((t) => t.stop()); void ctx.close(); return; }
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    // A timer, not animation frames: frames stop in a background tab, and the 5-minute limit must still hold there.
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      r.peak = Math.max(r.peak, rms);
      r.hidden ||= document.hidden;
      r.levels = [...r.levels.slice(1), Math.min(1, Math.sqrt(rms) * 2.4)];
      const seconds = Math.floor((performance.now() - r.started) / 1000);
      this.set({ levels: r.levels, seconds });
      if (seconds >= MAX_SECONDS) void this.stop();
    };
    const r: Rec = { stream, recorder, ctx, chunks: [], peak: 0, hidden: document.hidden, started: performance.now(), timer: setInterval(tick, 70), levels: Array(BARS).fill(0) };
    recorder.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
    // A microphone that goes away (a headset unplugged) ends the recording with what was said so far.
    for (const t of stream.getAudioTracks()) t.addEventListener('ended', () => { if (this.rec === r && this.snap.state === 'recording') void this.stop(); });
    this.rec = r;
    recorder.start(250);
    this.set({ state: 'recording' });
  }

  /** Ends the recording, then: text from the server, shown at once, then the cleaned-up version. */
  async stop() {
    const r = this.rec;
    if (!r || this.snap.state !== 'recording') return;
    // Set first, so a second stop (a click and a key-up together) does nothing.
    this.set({ state: 'transcribing' });
    if (r.recorder.state !== 'inactive') {
      const stopped = new Promise<void>((res) => { r.recorder.onstop = () => res(); });
      r.recorder.stop();
      await stopped;
    } else {
      // It stopped by itself (the microphone went away); its last chunk is still on the way.
      await new Promise((res) => setTimeout(res, 100));
    }
    if (this.rec !== r) return; // cancelled, or a new recording started, while the recorder finished
    const type = r.recorder.mimeType || 'audio/webm';
    const heard = r.ctx.state !== 'running' || r.hidden || r.peak >= SILENT;
    this.release();
    if (!heard) return this.fail(tr('voice.heardNothingCheckThat'));
    this.audio = { blob: new Blob(r.chunks, { type }), task: this.task, id: null };
    await this.recognize(true);
  }

  /** Retry on the panel: the same recording again (from the server's copy when it has one). */
  retry = () => { if (this.audio && this.snap.state === 'error') void this.recognize(false); };

  /**
   * Text from the server, shown at once, then the cleaned-up version. A dropped connection (the server restarting,
   * the network) is tried once more by itself after 2 s; any other failure keeps the recording for Retry.
   */
  private async recognize(again: boolean): Promise<void> {
    const a = this.audio;
    if (!a) return;
    clearTimeout(this.errTimer);
    const ac = new AbortController();
    this.abort = ac;
    this.set({ state: 'transcribing', note: null, canRetry: false });
    let raw: string, fallback: string | null = null, engine: VoiceEngine | null = null, polish = false;
    if (!a.id) a.blob = await toWav(a.blob);
    if (ac.signal.aborted || this.audio !== a) return;
    try {
      const r = a.id ? await api.voiceRetry(a.id, a.task, ac.signal) : await api.voiceTranscribe(a.blob, a.task, ac.signal);
      a.id = r.id;
      raw = r.text.trim();
      fallback = r.fallback;
      engine = r.engine;
      polish = r.polish;
    } catch (e) {
      if (ac.signal.aborted || this.audio !== a) return;
      // The server kept the recording although recognition failed: Retry runs its copy, not a second upload.
      if (e instanceof ApiError && typeof e.data.id === 'string') a.id = e.data.id;
      const dropped = e instanceof ApiError && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504);
      if (again && dropped) {
        await new Promise((res) => setTimeout(res, 2000));
        if (this.audio === a && !ac.signal.aborted) return this.recognize(false);
        return;
      }
      return this.failKeep(errorText(e));
    }
    if (ac.signal.aborted || this.audio !== a) return;
    if (!raw) return this.failKeep(tr('voice.couldNotMakeOut'));
    this.set({ state: polish ? 'polishing' : 'ready', raw, text: raw, fallback, engine, polished: polish });
    if (!polish) return this.deliver();
    try {
      const text = (await api.voicePolish(raw, a.task, this.target, ac.signal, a.id ?? undefined)).text.trim();
      if (ac.signal.aborted) return;
      if (!text) return this.fail(tr('voice.onlyNoiseNothingTo'));
      this.set({ state: 'ready', text });
    } catch (e) {
      if (ac.signal.aborted) return;
      this.set({ state: 'ready', text: raw, note: tr('voice.couldNotCleanIt', { error: errorText(e) }) });
    }
    this.deliver();
  }

  /** A failure with the recording still at hand: the panel stays, with Retry, until you retry or close it. */
  private failKeep(note: string) {
    this.set({ ...IDLE, state: 'error', note, canRetry: true });
  }

  /**
   * Types the result into the input; false when the input could not take it (the result stays). Your correction goes in
   * when you made one. While cleaning still runs, only the raw text can go in.
   */
  insert = (which?: 'raw' | 'text'): boolean => {
    const s = this.snap;
    if (s.state !== 'ready' && s.state !== 'polishing') return false;
    const t = (s.state === 'ready' && s.edited != null && which !== 'raw' ? s.edited : which === 'raw' || s.state === 'polishing' || s.useRaw ? s.raw : s.text).trim();
    if (t && (this.insertFn ?? this.toDraft)(t) === false) {
      this.set({ note: tr('voice.theTerminalIsNot') });
      return false;
    }
    // Your own correction went in: the server keeps it, and the dictionary learns the mishearing it fixed, compared
    // with the text the edit box started from (what was heard, or the cleaned-up text).
    const id = this.audio?.id;
    const shown = s.useRaw ? s.raw : s.text;
    if (id && s.state === 'ready' && s.edited != null && which !== 'raw' && s.edited.trim() !== shown.trim()) void api.voiceEdited(id, s.edited, shown).catch(() => undefined);
    this.reset();
    return true;
  };

  /** No box shows it: the text goes at the end of the box's draft; the terminal has none, so its result waits in the panel. */
  private toDraft = (add: string): boolean => {
    if (!this.draft) return false;
    setDraft(this.key, insertAt(null, getDraft(this.key) ?? '', add).next);
    return true;
  };

  redo = () => { this.reset(); void this.start(); };
  cancel = () => this.reset();

  private fail(note: string, blocked = false) {
    this.release();
    this.set({ ...IDLE, state: 'error', note, blocked });
    clearTimeout(this.errTimer);
    if (blocked) return;
    this.errTimer = setTimeout(() => { if (this.snap.state === 'error') this.reset(); }, Math.max(6000, note.length * 80)); // long enough to read
  }

  private release() {
    const r = this.rec;
    if (!r) return;
    this.rec = null;
    clearInterval(r.timer);
    if (r.recorder.state !== 'inactive') r.recorder.stop();
    r.stream.getTracks().forEach((t) => t.stop());
    void r.ctx.close();
  }

  private reset() {
    this.audio = null;
    this.release();
    this.abort?.abort();
    this.abort = null;
    clearTimeout(this.errTimer);
    if (active === this) active = null;
    this.set(IDLE);
    this.forget();
  }
}

/** One controller per box key, kept while it records, recognizes or holds a result, whether or not its box is on screen. */
const controllers = new Map<string, VoiceController>();
function controllerFor(key: string, target: VoiceTarget): VoiceController {
  let c = controllers.get(key);
  if (!c) { c = new VoiceController(target, key, target !== 'terminal'); controllers.set(key, c); }
  return c;
}

/** The box is closed on purpose (Cancel edit, Never mind): its recording or result goes too, and so does its draft. */
export function discardBox(key: string) {
  controllers.get(key)?.cancel();
  setDraft(key, null);
}

// ---------- the inputs on the page, for the talk key ----------

interface Reg { c: VoiceController; el: () => HTMLElement | null; focusedAt: number }
const regs = new Set<Reg>();

/** The talk key goes to: the recording or result already showing; else the input that has focus; else the terminal; else the last input used. */
function pick(): VoiceController | null {
  if (active && active.get().state !== 'idle' && active.shown()) return active;
  const list = [...regs].filter((r) => r.el()?.isConnected);
  const focus = document.activeElement;
  const inFocus = list.find((r) => focus && r.el()?.contains(focus));
  if (inFocus) return inFocus.c;
  const term = list.filter((r) => r.c.target === 'terminal').at(-1);
  if (term) return term.c;
  return list.sort((a, b) => b.focusedAt - a.focusedAt)[0]?.c ?? null;
}

/** The key held to talk, as it is called on the page. '' when it is off. */
export const TALK_KEY = () => keyWords('talk');

let keysOn = false;
function installKeys() {
  if (keysOn) return;
  keysOn = true;
  // By default the right Option alone, held: nothing on the page uses that, and Option with another key (a special
  // character) is left alone. It was Control once: too close to Ctrl+C, and macOS uses it to switch input sources.
  const HOLD_MS = 350;
  let wait: ReturnType<typeof setTimeout> | undefined;
  /** The one that talks while the key is down. */
  let held: VoiceController | null = null;
  /** The talk key is down. */
  let down = false;
  /** Another key or a click while the key is down: a shortcut, unless you have been talking for a while, which is then recognized. */
  const notTalk = () => { if (held && held.get().state === 'recording' && held.get().seconds >= 1) return letGo(); down = false; clearTimeout(wait); if (held) { held.cancel(); held = null; } };
  const letGo = () => {
    down = false;
    clearTimeout(wait);
    const c = held;
    held = null;
    if (c?.get().state === 'recording') void c.stop(); else if (c?.get().state === 'starting') c.cancel();
  };
  // Capture phase, so the terminal never sees the Esc / Enter meant for the voice panel (Esc would interrupt Claude).
  void readStatus();
  window.addEventListener('keydown', (e) => {
    if (isShortcut(e, 'talk')) {
      // Keys that type something (⌥ Space) type nothing here.
      if (keyOf(e)) { e.preventDefault(); e.stopPropagation(); }
      if (e.repeat || status?.enabled === false) return;
      down = true;
      clearTimeout(wait);
      wait = setTimeout(() => {
        const c = pick();
        if (!c) { toast(tr('voice.clickTheBoxYou', { talk_key: TALK_KEY() })); return; }
        if (!['idle', 'error', 'ready'].includes(c.get().state)) return;
        c.hold();
        held = c;
      }, HOLD_MS);
      return;
    }
    if (down) notTalk();
    const c = active;
    // A box that is not on screen (another tab) leaves Esc and Enter alone: its recognition runs on into its draft.
    if (!c || !c.shown() || c.get().state === 'idle' || (e.key !== 'Escape' && e.key !== 'Enter')) return;
    // Esc and Enter belong to the voice panel only while focus is on the page, in its input, on a mic button or in the
    // panel. Anywhere else they keep their own meaning: an Esc typed into another task's terminal must still reach Claude.
    const owner = [...regs].find((r) => r.c === c)?.el();
    const f = document.activeElement;
    const inPanel = !!f?.closest('.voice-panel');
    const here = !f || f === document.body || !!f.closest('.mic') || inPanel || !!owner?.contains(f);
    if (!here) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); c.cancel(); return; }
    // A focused button in the panel keeps its own Enter.
    if (e.key === 'Enter' && !e.shiftKey && !composing(e) && c.get().state === 'ready' && !(inPanel && f?.tagName === 'BUTTON')) {
      e.preventDefault();
      e.stopPropagation();
      c.insert();
    }
  }, true);
  window.addEventListener('keyup', (e) => { if (down && isLetGo(e, 'talk')) letGo(); }, true);
  window.addEventListener('mousedown', () => { if (down) notTalk(); }, true);
  window.addEventListener('wheel', () => { if (down) clearTimeout(wait); }, { capture: true, passive: true });
  // The key let go in another window is never heard here.
  window.addEventListener('blur', letGo);
}

/**
 * The controller of one input. `key` names the box (lib/drafts.ts): the same key gets the same controller back, with
 * its recording or result, after the box was away. `el` is the input's box (focus inside it routes the talk key here);
 * `insert` types text into it (false: it could not). Unmounting does not cancel (see detach).
 */
export function useVoice(target: VoiceTarget, key: string, el: RefObject<HTMLElement | null>, insert: (text: string) => boolean | void): VoiceController {
  const c = useMemo(() => controllerFor(key, target), [key, target]);
  useLayoutEffect(() => { c.insertFn = insert; });
  useEffect(() => {
    installKeys();
    c.attach();
    const reg: Reg = { c, el: () => el.current, focusedAt: 0 };
    const box = el.current;
    const onFocus = () => { reg.focusedAt = Date.now(); };
    box?.addEventListener('focusin', onFocus);
    regs.add(reg);
    return () => { regs.delete(reg); box?.removeEventListener('focusin', onFocus); c.detach(); };
  }, [c, el]);
  return c;
}

export const useVoiceSnap = (c: VoiceController) => useSyncExternalStore(c.subscribe, c.get);

/** Puts `add` at the caret of a controlled textarea (replacing a selection), with a space before it between words. */
export function insertAt(el: HTMLTextAreaElement | null, current: string, add: string): { next: string; caret: number } {
  const start = el ? el.selectionStart : current.length;
  const end = el ? el.selectionEnd : current.length;
  const before = current.slice(0, start);
  const cjk = /[　-鿿＀-￯]$/.test(before) || /^[　-鿿＀-￯]/.test(add);
  const sep = before && !/\s$/.test(before) && !cjk ? ' ' : '';
  const head = before + sep + add;
  return { next: head + current.slice(end), caret: head.length };
}

/** The parts of `to` that are not in `from` (a character-level longest common subsequence), for highlighting what the cleanup changed. */
export function changedParts(from: string, to: string): { text: string; changed: boolean }[] {
  const A = Array.from(from);
  const B = Array.from(to);
  const n = A.length;
  const m = B.length;
  if (!n || n * m > 4_000_000) return [{ text: to, changed: false }];
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * w + j] = A[i] === B[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
  const out: { text: string; changed: boolean }[] = [];
  const push = (t: string, changed: boolean) => { const last = out.at(-1); if (last && last.changed === changed) last.text += t; else out.push({ text: t, changed }); };
  let i = 0;
  let j = 0;
  while (j < m) {
    if (i < n && A[i] === B[j]) { push(B[j]!, false); i++; j++; }
    else if (i < n && dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i++;
    else { push(B[j]!, true); j++; }
  }
  return out;
}
