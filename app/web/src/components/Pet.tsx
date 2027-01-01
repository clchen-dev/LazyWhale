// Pets (beta; Settings → Pets; plugins/pets/src/pets.ts, docs/PETS.md): LazyWhale as a small character. It sits in a corner of
// the page, or on the desktop above every app (desktop/, the same component in a window of its own: mode "desktop").
// It is always called LazyWhale, whatever it looks like: the logo's whale, or a look of your own.
//
// It sits still almost all the time, so it never pulls the eye from what you read. It moves in single, short moves:
//   - a greeting when it appears (or its look changes);
//   - a reaction when the pointer goes over it (at most every 20 s);
//   - one move when its state changes (the state's `motion` in pet.json, played once, with the state's frames);
//   - one move at random every 2-5 minutes while idle; when something waits on you, one more after 10 minutes.
// Moves are the look's own gestures (pet.json) plus moves drawn here with CSS (hop, stretch, turn, nod, wiggle, bob),
// picked at random and never the same one twice in a row. Between moves it shows the state's first frame and the
// marks for the state (thinking dots, sound arcs, "!", "z", sparkles), which settle after a few beats. State changes
// are smoothed so it does not flicker, and short lines in a bubble from the pack's phrase table come with cooldowns
// so it talks rarely. A click opens a small box to talk to LazyWhale (typing or voice) through the same chat as the LazyWhale page.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PetInfo, PetSayKey, PetState, PetsView, Settings } from '@ws/shared';
import { api, errorText } from '../api';
import { usePluginState, useSnapshot } from '../queries';
import { useNewPage } from '../lib/newPage';
import { useWaitCounts } from './Board';
import { toast } from '../store';
import { pageOf } from '../lib/pages';
import { withBase } from '../lib/base';
import { useShortcutSync } from '../lib/shortcuts';
import { tr, useLang } from '../lib/i18n';
import { useAway } from '../lib/menus';
import { anyVoiceRecording, subscribeAnyVoice } from '../lib/voice';
import { ReplyBox } from './ReplyBox';
import { Markdown } from './Markdown';

// Retried until it comes, like the snapshot: a window that loaded while LazyWhale restarted must not stay without its looks.
export const usePets = (on = true) => useQuery({ enabled: on, queryKey: ['plugin', 'lazywhale.pets'], queryFn: api.pets, staleTime: 60_000, retry: true, retryDelay: (n) => Math.min(15000, 1000 * 2 ** n) });

/**
 * The look in use. It follows the settings, not the list's `current`: every window (the page and the desktop window)
 * gets each settings change over the socket at once, while the list is fetched once and kept. Reading `current` left
 * the desktop window on the old look after a switch. When the chosen look cannot be used, the server's pick
 * (pets.ts current(): Claude, else the first that works) stands.
 */
export function lookInUse(view: PetsView | undefined, chosen: string | undefined): PetInfo | null {
  if (!view) return null;
  const ok = (id: string | undefined) => (id ? view.pets.find((p) => p.id === id && !p.problem) : undefined);
  return ok(chosen) ?? ok(view.current) ?? view.pets.find((p) => !p.problem) ?? null;
}

/** The bridge the desktop window gives its page (app/desktop/preload.cjs); absent in a browser. */
interface DesktopBridge {
  interactive(on: boolean): void;
  dragStart(): void;
  dragEnd(): void;
  openWhale(path: string): void;
  // Missing from a desktop window started before they were added (it restarts on its own after an update).
  petSize?(w: number, h: number): void;
  onEdge?(cb: (edge: 'top' | 'bottom') => void): () => void;
  edgeReady?(): void;
  alive?(state: 'shown' | 'hidden' | 'waiting'): void;
}
const desk = (): DesktopBridge | undefined => {
  // mossDesktop: a pet window that was open during an update still has the bridge's older name.
  const w = window as unknown as { whaleDesktop?: DesktopBridge; mossDesktop?: DesktopBridge };
  return w.whaleDesktop ?? w.mossDesktop;
};

// Kept in this browser only: where the pet sits on the page.
const POS = 'lazywhale.pet.pos';
const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
};

const SLEEP_AFTER = 20 * 60_000;
const ANSWER_FOR = 10_000;
const HAPPY_FOR = 6000;
/** Lines it says on its own, at most this often (by the speech setting). */
const CHATTER: Record<Settings['petSpeech'], number> = { chatty: 4 * 60_000, normal: 12 * 60_000, quiet: Infinity, off: Infinity };
/** Moves drawn by the page (styles.css .pet.mv-<name>), the same for every look, and how long each runs (match the CSS). */
const CSS_MOVES: Record<string, number> = { hop: 1100, bob: 1800, lean: 1600, sway: 2400, shake: 700, stretch: 1200, turn: 1000, nod: 1000, wiggle: 900 };
/** The ones picked at random (lean, sway and shake are only a state's entry move). */
const RANDOM_MOVES = ['hop', 'bob', 'stretch', 'turn', 'nod', 'wiggle'];
/** A move while idle comes this long after the last move, at random between the two. */
const IDLE_MOVE: [number, number] = [2 * 60_000, 5 * 60_000];
/** While it rests: a blink (now and then a glance) this often, at random between the two. Not a move: it never delays one. */
const MICRO: [number, number] = [4000, 9000];
const MICRO_STATES = new Set<PetState>(['idle', 'needs-you']);
/** The pointer going over it starts a move at most this often. */
const HOVER_REST = 20_000;
/** Something still waits on you after this long: one more move, and a line. */
const NUDGE_AFTER = 10 * 60_000;
/** States that show at once; the others wait a moment, so a quick flip does not flicker. */
const URGENT = new Set<PetState>(['listening', 'talking', 'needs-you', 'happy']);
const now = () => Date.now();

/** Time on screen for a line: longer lines stay longer (Chinese characters count double). */
const readMs = (text: string) => Math.round(Math.min(6500, Math.max(3000, 1900 + 180 * text.length * (/[一-鿿]/.test(text) ? 2 : 1))));

/** "Hide for today": until 7:00 tomorrow, this Mac's time. */
export const tomorrowMorning = (from = new Date()) => { const d = new Date(from); d.setDate(d.getDate() + 1); d.setHours(7, 0, 0, 0); return d.toISOString(); };

/** The pet's look in the reader's language: its name ("LazyWhale" / "懒鲸") and description. */
export function lookName(p: PetInfo, lang: string) { return p.names[lang as 'en' | 'zh'] ?? p.name; }
export function lookDescription(p: PetInfo, lang: string) { return p.descriptions[lang as 'en' | 'zh'] ?? p.description; }

/** One short move: a CSS move by name, with frames played meanwhile (a gesture's, or a state's on entry). */
interface Move { name: string; frames?: string[]; fps: number; ms: number }

/** Frames of a move at their speed, while it runs. */
function useFrames(frames: string[] | undefined, fps: number): string | null {
  const [i, setI] = useState(0);
  useEffect(() => {
    setI(0);
    if (!frames || frames.length < 2) return;
    let n = 0;
    const t = setInterval(() => setI(++n % frames.length), 1000 / fps);
    return () => clearInterval(t);
  }, [frames, fps]);
  return frames ? frames[Math.min(i, frames.length - 1)] ?? null : null;
}

/** Picks a line for a moment, not one of the last few said. */
function useLines(pet: PetInfo | null, lang: string) {
  const recent = useRef<string[]>([]);
  return useCallback((key: PetSayKey): string | null => {
    const lines = pet?.say[lang as 'en' | 'zh']?.[key] ?? pet?.say.en?.[key] ?? [];
    if (!lines.length) return null;
    const fresh = lines.filter((l) => !recent.current.includes(l));
    const from = fresh.length ? fresh : lines;
    const pick = from[Math.floor(Math.random() * from.length)]!;
    recent.current = [...recent.current, pick].slice(-8);
    return pick;
  }, [pet, lang]);
}

export function Pet({ mode = 'page' }: { mode?: 'page' | 'desktop' }) {
  const { data } = useSnapshot();
  // Its window has no Shell.
  useShortcutSync(data?.settings?.shortcuts);
  const state = usePluginState('lazywhale.pets');
  const q = usePets(state === 'running');
  const lang = useLang();
  const s = data?.settings;
  const desktop = mode === 'desktop';
  const pet = useMemo(() => lookInUse(q.data, s?.pet), [q.data, s?.pet]);
  const reduce = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const still = reduce || s?.petMotion === false;
  const [pos, setPos] = useState(() => store.get<{ right: number; bottom: number }>(POS, { right: 24, bottom: 24 }));
  // Desktop window: the edge the pet sits at. Near a screen's top it is the top edge, and the box opens below it.
  const [edge, setEdge] = useState<'top' | 'bottom'>('bottom');
  const edgeShown = useRef(false);
  const sizeSent = useRef<[number, number] | null>(null);
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const box = useAway<HTMLDivElement>(menu, () => setMenu(false));
  const [bubble, setBubble] = useState<{ text: string; until: number; answer?: boolean } | null>(null);
  const [lastActive, setLastActive] = useState(now());
  const [tick, setTick] = useState(now());
  const [move, setMove] = useState<Move | null>(null);
  const lastMove = useRef<{ name: string | null; at: number; hover: number }>({ name: null, at: now(), hover: 0 });
  const [idleBeat, setIdleBeat] = useState(0);
  const [happyUntil, setHappyUntil] = useState(0);
  const [shown, setShown] = useState<PetState>('idle');
  const shownSince = useRef(now());
  const waitingSince = useRef<number | null>(null);
  const lastChat = useRef(now());
  const recording = useSyncExternalStore(subscribeAnyVoice, anyVoiceRecording);
  const dragAt = useRef<{ x: number; y: number; right: number; bottom: number; moved: boolean; pressAt: number } | null>(null);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = useLines(pet, lang);
  const speech = s?.petSpeech ?? 'normal';

  const talk = useCallback((text: string | null, answer = false) => {
    if (!text || speech === 'off') return;
    setBubble({ text, until: now() + (answer ? ANSWER_FOR : readMs(text)), answer });
  }, [speech]);

  useEffect(() => {
    const wake = () => setLastActive(now());
    window.addEventListener('pointerdown', wake); window.addEventListener('keydown', wake);
    return () => { window.removeEventListener('pointerdown', wake); window.removeEventListener('keydown', wake); };
  }, []);
  useEffect(() => { if (bubble && tick > bubble.until) setBubble(null); }, [tick, bubble]);

  // LazyWhale's chat on the LazyWhale page (scope null): a new answer shows in the bubble.
  const chat = (data?.dispatch ?? []).filter((e) => (e.scope ?? null) === null);
  const lastWhale = [...chat].reverse().find((e) => e.role === 'lazywhale' && !e.pending) ?? null;
  const thinking = chat.some((e) => e.pending) || (chat.at(-1)?.role === 'you' && now() - Date.parse(chat.at(-1)!.at) < 5 * 60_000);
  // The last answer as Markdown, parsed once per answer (not on every render while the box is open).
  const lastMd = useMemo(() => (lastWhale ? <Markdown text={lastWhale.text.length > 600 ? `${lastWhale.text.slice(0, 600)}…` : lastWhale.text} /> : null), [lastWhale?.text]); // eslint-disable-line react-hooks/exhaustive-deps
  const seenAnswer = useRef<number | null>(null);
  useEffect(() => {
    if (!lastWhale) return;
    if (seenAnswer.current === null) { seenAnswer.current = lastWhale.id; return; }
    if (lastWhale.id === seenAnswer.current) return;
    seenAnswer.current = lastWhale.id;
    if (!open) talk(lastWhale.text.replace(/\s+/g, ' ').slice(0, 160) + (lastWhale.text.length > 160 ? '…' : ''), true);
  }, [lastWhale, open, talk]);

  // A task finished: a little happy hop.
  const doneCount = (data?.tasks ?? []).filter((t) => t.state === 'done').length;
  const seenDone = useRef<number | null>(null);
  useEffect(() => {
    if (seenDone.current !== null && doneCount > seenDone.current) setHappyUntil(now() + HAPPY_FOR);
    seenDone.current = doneCount;
  }, [doneCount]);

  // What waits on you: the same number as the 等你 tab and the left column (shared/waiting.ts), what blocks on you now.
  // Messages are not added on top: one that is yours is already a card on that page.
  const queue = useWaitCounts().block;
  const waiting = queue;
  const prevWaiting = useRef(waiting);
  useEffect(() => {
    if (waiting > prevWaiting.current) talk(say('needs-you'));
    if (waiting && waitingSince.current === null) waitingSince.current = now();
    if (!waiting) waitingSince.current = null;
    prevWaiting.current = waiting;
  }, [waiting, say, talk]);
  const waitedMs = waitingSince.current ? tick - waitingSince.current : 0;

  // The clock (`tick`) moves only when something is due: a bubble ends, it falls asleep, a happy hop ends, a hide
  // ends, a long wait earns a nudge, a question stops counting as "thinking". No re-render every second all day.
  const lastYou = chat.at(-1)?.role === 'you' ? Date.parse(chat.at(-1)!.at) + 5 * 60_000 : 0;
  const hiddenTill = s?.petHiddenUntil ? Date.parse(s.petHiddenUntil) : 0;
  useEffect(() => {
    const due = [bubble?.until ?? 0, lastActive + SLEEP_AFTER, happyUntil, hiddenTill, waitingSince.current ? waitingSince.current + NUDGE_AFTER : 0, lastYou]
      .filter((t) => t > tick);
    const next = due.length ? Math.min(...due) : tick + 60_000;
    const t = setTimeout(() => setTick(now()), Math.min(60_000, Math.max(250, next - now() + 50)));
    return () => clearTimeout(t);
  }, [tick, bubble, lastActive, happyUntil, hiddenTill, waiting, lastYou]);

  // A greeting the first time it shows today (not when quiet), then a line now and then when nothing happens.
  useEffect(() => {
    if (!pet || speech === 'off' || speech === 'quiet') return;
    const key = `lazywhale.pet.greeted.${mode}`;
    const today = new Date().toDateString();
    if (store.get<string>(key, '') === today) return;
    store.set(key, today);
    const hr = new Date().getHours();
    const t = setTimeout(() => talk(say(hr < 5 || hr >= 23 ? 'greet-night' : hr < 12 ? 'greet-morning' : hr < 18 ? 'greet-afternoon' : 'greet-evening')), 1500);
    return () => clearTimeout(t);
  }, [pet, speech, say, talk, mode]);

  // One move at a time; it ends on its own. A look's gesture plays its frames once; a CSS move keeps the frame shown.
  const play = useCallback((name?: string, frames?: { frames: string[]; fps: number }) => {
    if (!pet || still) return;
    const pool = [...Object.keys(pet.gestures), ...RANDOM_MOVES].filter((n) => n !== lastMove.current.name);
    const n = name ?? pool[Math.floor(Math.random() * pool.length)]!;
    const g = pet.gestures[n];
    const m: Move = g ? { name: n, frames: g.frames, fps: g.fps, ms: (g.frames.length / g.fps) * 1000 }
      : { name: n, frames: frames && frames.frames.length > 1 ? frames.frames : undefined, fps: frames?.fps ?? 2, ms: CSS_MOVES[n] ?? 1500 };
    lastMove.current = { ...lastMove.current, name: n, at: now() };
    setMove(m);
  }, [pet, still]);
  useEffect(() => { if (!move) return; const t = setTimeout(() => setMove(null), move.ms); return () => clearTimeout(t); }, [move]);
  // A greeting when it appears, and when its look changes.
  useEffect(() => {
    if (!pet) return;
    const t = setTimeout(() => play(pet.gestures.wave ? 'wave' : 'hop'), 800);
    return () => clearTimeout(t);
  }, [pet?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The pointer went over it: a move, unless one just ran or the last reaction was under 20 s ago.
  const reactToPointer = () => {
    if (move || now() - lastMove.current.at < 3000 || now() - lastMove.current.hover < HOVER_REST) return;
    lastMove.current.hover = now();
    play();
  };

  // What it is doing, before smoothing.
  const sleepy = tick - lastActive > SLEEP_AFTER;
  const raw: PetState = recording ? 'listening' : bubble?.answer ? 'talking' : happyUntil > tick ? 'happy' : thinking ? 'thinking' : waiting ? 'needs-you' : sleepy ? 'sleeping' : 'idle';
  useEffect(() => {
    if (raw === shown) return;
    // Urgent states show at once; others wait 0.7 s and do not replace a state shown less than 3 s ago.
    const delay = URGENT.has(raw) ? 0 : Math.max(700, 3000 - (now() - shownSince.current));
    const t = setTimeout(() => {
      if (shown === 'sleeping' && raw !== 'sleeping' && speech !== 'quiet') talk(say('wake'));
      setShown(raw); shownSince.current = now();
      // One move into the new state: its motion played once, with its frames; then still.
      const st = pet?.states[raw];
      const entry = st && st.motion in CSS_MOVES ? st.motion : st && st.frames.length > 1 ? 'none' : null;
      if (entry) play(entry, st); else setMove(null);
    }, delay);
    return () => clearTimeout(t);
  }, [raw, shown, say, talk, speech, pet, play]);

  // While idle: one move every 2-5 minutes after the last one, and a line now and then.
  useEffect(() => {
    if (shown !== 'idle' || !pet || move) return;
    const wait = Math.max(5000, lastMove.current.at + IDLE_MOVE[0] + Math.random() * (IDLE_MOVE[1] - IDLE_MOVE[0]) - now());
    const t = setTimeout(() => {
      lastMove.current.at = now();
      play();
      if (now() - lastChat.current > CHATTER[speech] && !open) { lastChat.current = now(); talk(say('idle')); }
      setIdleBeat((b) => b + 1);
    }, wait);
    return () => clearTimeout(t);
  }, [shown, pet, move, idleBeat, speech, open, say, talk, play]);

  // Small signs of life between moves: the look's blink, sometimes a glance. They leave the move clock alone.
  useEffect(() => {
    if (!pet || still || move || !MICRO_STATES.has(shown)) return;
    const pool = ['blink', 'blink', 'blink', 'glance'].filter((n) => pet.gestures[n]);
    if (!pool.length) return;
    const t = setTimeout(() => {
      const n = pool[Math.floor(Math.random() * pool.length)]!, g = pet.gestures[n]!;
      setMove({ name: n, frames: g.frames, fps: g.fps, ms: (g.frames.length / g.fps) * 1000 });
    }, MICRO[0] + Math.random() * (MICRO[1] - MICRO[0]));
    return () => clearTimeout(t);
  }, [pet, still, move, shown]);

  // Something has waited on you a long time: one more move and a line, once per wait.
  const nudged = useRef(false);
  useEffect(() => {
    if (!waiting) { nudged.current = false; return; }
    if (waitedMs < NUDGE_AFTER || nudged.current) return;
    nudged.current = true;
    play('wiggle');
    if (speech !== 'quiet') talk(say('needs-you-long'));
  }, [waiting, waitedMs, speech, play, say, talk]);
  useEffect(() => { if (shown === 'thinking' && speech === 'chatty') talk(say('thinking')); }, [shown, speech, say, talk]);

  const st = pet ? pet.states[shown] ?? pet.states.idle! : null;
  const moveFrame = useFrames(move?.frames, move?.fps ?? 2);
  const frame = moveFrame || (st?.frames[0] ?? null);

  // Kept on screen when the window gets smaller (page mode).
  useEffect(() => {
    if (desktop) return;
    const fit = () => setPos((p) => ({ right: Math.min(Math.max(0, p.right), Math.max(0, innerWidth - 60)), bottom: Math.min(Math.max(0, p.bottom), Math.max(0, innerHeight - 60)) }));
    fit(); window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit);
  }, [desktop]);
  useEffect(() => {
    if (!open && !menu) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setMenu(false); } };
    window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc);
  }, [open, menu]);
  useEffect(() => (desktop ? desk()?.onEdge?.((e) => { edgeShown.current = true; setEdge(e); }) : undefined), [desktop]);
  // Laid out for a new edge: the window may now move into place.
  useLayoutEffect(() => {
    if (!edgeShown.current) return;
    edgeShown.current = false;
    requestAnimationFrame(() => desk()?.edgeReady?.());
  }, [edge]);
  // In the desktop window, clicks fall through to the apps below except over the pet, its bubble, box and menu.
  const hover = (on: boolean) => desk()?.interactive(on || open || menu);
  useEffect(() => { desk()?.interactive(open || menu); }, [open, menu]);

  const hidden = !!s?.petHiddenUntil && Date.parse(s.petHiddenUntil) > tick;
  const onDesktop = s?.petWhere === 'desktop' && q.data?.desktop.state === 'running';
  // Desktop window: tell it what this page shows, now and every 15 s (app/desktop/watchdog.cjs). It reloads a page that
  // goes quiet or keeps waiting, so LazyWhale never stays invisible while the window runs.
  const showing: 'shown' | 'hidden' | 'waiting' = !s || !state || (state === 'running' && !q.data) ? 'waiting'
    : state !== 'running' || hidden || s.petWhere !== 'desktop' || !pet || !frame ? 'hidden' : 'shown';
  useEffect(() => {
    if (!desktop) return;
    desk()?.alive?.(showing);
    const t = setInterval(() => desk()?.alive?.(showing), 15_000);
    return () => clearInterval(t);
  }, [desktop, showing]);
  if (!s || state !== 'running' || !pet || !frame || hidden || (!desktop && onDesktop) || (desktop && s.petWhere !== 'desktop')) return null;

  const scale = (s.petScale ?? 100) / 100;
  const [w, h] = pet.size.map((n) => Math.round(n * scale)) as [number, number];
  if (desktop && (sizeSent.current?.[0] !== w || sizeSent.current?.[1] !== h)) { sizeSent.current = [w, h]; desk()?.petSize?.(w, h); }

  const down = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragAt.current = { x: e.clientX, y: e.clientY, right: pos.right, bottom: pos.bottom, moved: false, pressAt: now() };
  };
  const drag = (e: RPointerEvent) => {
    const d = dragAt.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    if (!d.moved && desktop) desk()?.dragStart();
    d.moved = true;
    if (!desktop) setPos({ right: Math.min(Math.max(0, d.right - dx), innerWidth - w), bottom: Math.min(Math.max(0, d.bottom - dy), innerHeight - h) });
  };
  const up = () => {
    const d = dragAt.current;
    dragAt.current = null;
    if (!d) return;
    if (d.moved) { if (desktop) desk()?.dragEnd(); else store.set(POS, pos); return; }
    // A long press is a pat: a happy hop and a line. A click opens the box.
    if (now() - d.pressAt > 600) { setHappyUntil(now() + 2500); talk(say('poke')); return; }
    setOpen((o) => !o); setBubble(null); setMenu(false);
  };
  // The drag was taken away (Cmd-Tab, Mission Control, a system dialog): no pointerup comes, so end it here, or the
  // desktop window would keep following the mouse. After a normal pointerup there is nothing left to end.
  const cancel = () => {
    const d = dragAt.current;
    dragAt.current = null;
    if (d?.moved) { if (desktop) desk()?.dragEnd(); else store.set(POS, pos); }
  };
  const wheel = (e: React.WheelEvent) => {
    const next = Math.min(160, Math.max(60, (s.petScale ?? 100) + (e.deltaY < 0 ? 10 : -10)));
    clearTimeout(wheelTimer.current);
    wheelTimer.current = setTimeout(() => void api.setSettings({ petScale: next }).catch(() => undefined), 150);
  };
  const openPage = (path: string) => {
    if (desktop) { desk()?.openWhale(path); return; }
    window.history.pushState(null, '', withBase(path));
    window.dispatchEvent(new PopStateEvent('popstate'));
  };
  const go = (tab: 'chat' | 'now' | 'signals') => { setOpen(false); openPage(pageOf(tab) ?? '/'); };
  const hideUntil = (until: string, msg: string) => { setMenu(false); setOpen(false); void api.setSettings({ petHiddenUntil: until }).then(() => toast(msg), (e) => toast(errorText(e), true)); };
  const send = async (text: string) => { await api.dispatch(text); talk(say('thinking')); };
  const above = desktop ? edge === 'bottom' : innerHeight - pos.bottom - h > 360;
  const style = { ...(desktop ? {} : { right: pos.right, bottom: pos.bottom }), ['--pet-accent' as string]: pet.accent ?? 'var(--work)' } as React.CSSProperties;
  const mv = still ? 'off' : move && move.name in CSS_MOVES ? move.name : 'none';

  return (
    <div ref={box} className={`pet-wrap ${desktop ? 'desktop' : ''} ${above ? 'up' : 'down'}`} style={style}>
      {bubble && !open && (
        <button type="button" className={`pet-bubble ${bubble.answer ? 'answer' : ''}`} onClick={() => { setOpen(true); setBubble(null); }} onPointerEnter={() => hover(true)} onPointerLeave={() => hover(false)} title={tr('前往', 'Open')}>
          {bubble.answer && <b>{tr('LazyWhale', 'LazyWhale')} · </b>}<span>{bubble.text}</span>
        </button>
      )}
      {open && (
        <div className="pet-panel" role="dialog" aria-label={tr('和 LazyWhale 对话', 'Talk to LazyWhale')} onPointerEnter={() => hover(true)} onPointerLeave={() => hover(false)}>
          <header className="pet-panel-h">
            <b>{tr('LazyWhale', 'LazyWhale')}</b><span className="grow" />
            <button type="button" className="plainbtn dim" aria-label={tr('关闭', 'Close')} onClick={() => setOpen(false)}>✕</button>
          </header>
          {lastWhale && <div className="pet-last small"><span className="dim">{tr('LazyWhale 刚说：', 'LazyWhale said: ')}</span>{lastMd}</div>}
          <ReplyBox draft="pet" className="wide" minRows={3} autoFocus placeholder={tr('和 LazyWhale 说点什么…', 'Tell LazyWhale…')} onSend={(t) => send(t)} />
          <div className="pet-actions">
            <button type="button" className="btn small" onClick={() => go('now')}>{tr('待处理', 'Waiting')}{queue ? ` · ${queue}` : ''}</button>
            <button type="button" className="btn small" onClick={() => go('signals')}>{tr('收件箱', 'Inbox')}</button>
            <button type="button" className="btn small" onClick={() => go('chat')}>{tr('完整对话', 'Full chat')}</button>
          </div>
        </div>
      )}
      {menu && (
        <div className="pet-menu" role="menu" onPointerEnter={() => hover(true)} onPointerLeave={() => hover(false)}>
          <button type="button" role="menuitem" onClick={() => hideUntil(new Date(now() + 3600_000).toISOString(), tr('LazyWhale 会隐藏一小时；在 设置 → 宠物 中可以随时叫它回来', 'LazyWhale is hidden for an hour; Settings → Pets brings it back now'))}>{tr('隐藏一小时', 'Hide for an hour')}</button>
          <button type="button" role="menuitem" onClick={() => hideUntil(tomorrowMorning(), tr('LazyWhale 今天先隐藏，明早 7 点回来；在 设置 → 宠物 中可以随时叫它回来', 'LazyWhale is hidden for today, back at 7:00 tomorrow; Settings → Pets brings it back now'))}>{tr('今天先隐藏', 'Hide for today')}</button>
          {desktop
            ? <button type="button" role="menuitem" onClick={() => { setMenu(false); void api.setSettings({ petWhere: 'page' }); }}>{tr('改为显示在页面中', 'Show it in the page instead')}</button>
            : <button type="button" role="menuitem" onClick={() => { setMenu(false); void api.setSettings({ petWhere: 'desktop' }); }}>{tr('放到桌面上（浏览器之外）', 'Put it on the desktop (outside the browser)')}</button>}
          {!desktop && <button type="button" role="menuitem" onClick={() => { setMenu(false); setPos({ right: 24, bottom: 24 }); store.set(POS, null); }}>{tr('回到角落', 'Back to the corner')}</button>}
          <button type="button" role="menuitem" onClick={() => { setMenu(false); openPage('/settings/pets'); }}>{tr('更换形象和更多设置…', 'Change its look, more settings…')}</button>
        </div>
      )}
      <div className="pet-stage" style={{ width: w, height: h }}>
        {!still && <span className={`pet-shadow mv-${mv}`} style={{ left: `${pet.anchor[0] * 100}%`, top: `${pet.anchor[1] * 100}%` }} aria-hidden />}
        <button
          type="button" className={`pet s-${shown} mv-${mv}${pet.pixelated ? ' pixel' : ''}`} style={{ width: w, height: h }}
          aria-label={tr('LazyWhale：点一下和我说话', 'LazyWhale: click to talk to me')} aria-expanded={open}
          title={tr('LazyWhale（点击说话，拖动移动位置，滚轮调整大小，长按摸摸它，右键查看更多）', 'LazyWhale (click to talk, drag to move, scroll to resize, long-press to pat, right-click for more)')}
          onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel} onPointerEnter={() => { hover(true); reactToPointer(); }} onPointerLeave={() => hover(false)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); } }}
          onWheel={wheel} onContextMenu={(e) => { e.preventDefault(); setMenu((m) => !m); setOpen(false); }}
        >
          <img src={frame} alt="" draggable={false} />
        </button>
        {!still && <Marks state={shown} />}
        {/* The badge is the 等你 number itself; a conversation where someone waits moves the pet's mood, not this number. */}
        {queue > 0 && <span className="pet-badge" aria-label={tr(`${queue} 件待处理`, `${queue} waiting on you`)}>{queue}</span>}
      </div>
    </div>
  );
}

/** The little marks around the pet for its state, the same for every look. */
function Marks({ state }: { state: PetState }) {
  if (state === 'thinking') return <span className="pet-marks dots" aria-hidden><i /><i /><i /></span>;
  if (state === 'sleeping') return <span className="pet-marks zzz" aria-hidden><i>z</i><i>z</i><i>Z</i></span>;
  if (state === 'needs-you') return <span className="pet-marks bang" aria-hidden><i>!</i></span>;
  if (state === 'listening') return <span className="pet-marks waves" aria-hidden><i /><i /></span>;
  if (state === 'happy') return <span className="pet-marks sparkles" aria-hidden><i>✦</i><i>✧</i><i>✦</i></span>;
  return null;
}

/** The desktop window's page (app/desktop/main.cjs loads /pet): only LazyWhale, on a transparent background. */
export function PetDesktop() {
  useEffect(() => { document.documentElement.classList.add('pet-desktop'); }, []);
  // The window outlives LazyWhale's restarts (an update), so it reloads itself when the server comes back with
  // another page, like the page does; otherwise it would keep running the code it first loaded.
  useNewPage();
  return <Pet mode="desktop" />;
}

/** Settings → Pets: LazyWhale's look. */
/** The looks to pick from. With no look of your own there is nothing to pick: only what it looks like. */
export function PetPicker() {
  const q = usePets();
  const { data } = useSnapshot();
  const lang = useLang();
  const [busy, setBusy] = useState(false);
  const save = async (patch: Partial<Settings>) => {
    setBusy(true);
    try { await api.setSettings(patch); void q.refetch(); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const v = q.data;
  const inUse = lookInUse(v, data?.settings?.pet)?.id;
  const only = v?.pets.length === 1 ? v.pets[0]! : null;
  if (only && !only.problem) return <span className={`pet-thumb pet-only${only.pixelated ? ' pixel' : ''}`}><img src={only.states.idle!.frames[0]} alt={lookDescription(only, lang)} /></span>;
  return (
    <div className="pet-pick">
      {!v ? <span className="dim small">{q.error ? errorText(q.error) : tr('读取中…', 'Loading…')}</span> : (
        <div className="theme-cards pet-cards" role="radiogroup" aria-label={tr('LazyWhale 的形象', "LazyWhale's look")}>
          {v.pets.map((p) => {
            const sel = inUse === p.id;
            return (
              <button key={p.id} type="button" role="radio" aria-checked={sel} disabled={busy || !!p.problem} className={`theme-card ${sel ? 'on' : ''}`} onClick={() => void save({ pet: p.id })} title={p.problem ?? lookDescription(p, lang)}>
                <span className={`pet-thumb${p.pixelated ? ' pixel' : ''}`}>{p.states.idle && <img src={p.states.idle.frames[0]} alt="" />}</span>
                <span className="theme-name">{lookName(p, lang)}{sel ? <span className="chip work">{tr('使用中', 'In use')}</span> : p.source === 'yours' ? <span className="chip off">{tr('自定义', 'Yours')}</span> : null}</span>
                <span className={`ui-desc small ${p.problem ? 'bad' : 'dim'}`}>{p.problem ? tr(`无法使用：${p.problem}`, `Cannot be used: ${p.problem}`) : lookDescription(p, lang)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
