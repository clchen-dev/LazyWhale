// What keeps the desktop pet from vanishing while its window still runs (main.cjs; docs/PETS.md "Never lost"). Pure
// decisions, no Electron, so plugins/pets/test/petwatchdog.mts can check them.
//
// The page (/pet) says every BEAT_MS what it shows: "shown" (LazyWhale is drawn), "hidden" (on purpose: Pets off, hidden
// for an hour or today, or shown in the page instead) or "waiting" (it has not got the settings or the looks yet).
// The window reloads the page when:
// - nothing was heard from it for STALL_MS since it was loaded or last spoke: the page never came up, its script
//   stopped (an error took the whole tree down), or it hangs;
// - it has said "waiting" for WAIT_MS: it came up while LazyWhale was restarting and never got what it needs.
// After the Mac slept (no check for more than two beats), the page gets a fresh grace period instead of a reload.
//
// Every (re)load goes through one timer (loader): a load that fails is tried again once, 5 s later. A failure the
// window caused itself (a new load cancels the one in flight, ERR_ABORTED) is not a failure. Before this, both the
// loadURL promise and did-fail-load scheduled a retry, and each retry cancelled the load before it, so while LazyWhale was
// down the loads doubled every 5 s and kept cancelling each other once it came back: the window stayed blank.

const BEAT_MS = 15_000;
const STALL_MS = 60_000;
const WAIT_MS = 90_000;
const STATES = ['shown', 'hidden', 'waiting'];

/**
 * Whether the page must be loaded again now.
 * @param {{ now: number, navAt: number, beat: null | { at: number, state: string, since: number } }} s
 *   navAt: when the page was last (re)loaded; beat: the page's last word, and since when it says that state.
 * @returns {null | 'stalled' | 'waiting'}
 */
function verdict({ now, navAt, beat }) {
  const heard = Math.max(navAt, beat?.at ?? 0);
  if (now - heard > STALL_MS) return 'stalled';
  if (beat && beat.at >= navAt && beat.state === 'waiting' && now - Math.max(beat.since, navAt) > WAIT_MS) return 'waiting';
  return null;
}

/** The page's next word folded into the last one (unknown words are ignored). */
function heard(beat, state, now) {
  if (!STATES.includes(state)) return beat;
  return { at: now, state, since: beat && beat.state === state ? beat.since : now };
}

/** True when the last check was more than two beats ago: the Mac slept, the page did not go quiet. */
function slept(lastCheck, now) {
  return lastCheck != null && now - lastCheck > 2 * BEAT_MS;
}

/** Chromium's code for a load cancelled by a newer one. */
const ERR_ABORTED = -3;
/** Whether a failed load deserves a retry: the page itself (not a frame in it), and not one we cancelled. */
const retryable = (code, isMainFrame) => isMainFrame !== false && code !== ERR_ABORTED;

/**
 * One pending (re)load at most. soon(ms) schedules load() unless one is already pending; now() loads at once and
 * drops a pending one. timers is { setTimeout, clearTimeout } (fake ones in the test).
 */
function loader(load, timers = globalThis) {
  let pending = null;
  return {
    soon(ms) { if (pending) return false; pending = timers.setTimeout(() => { pending = null; load(); }, ms); return true; },
    now() { if (pending) { timers.clearTimeout(pending); pending = null; } load(); },
    get pending() { return pending != null; },
  };
}

/** Whether a point (the pet's centre) lies on one of the screens' bounds. */
function onAnyDisplay(p, displays) {
  return displays.some(({ bounds: b }) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height);
}

module.exports = { BEAT_MS, STALL_MS, WAIT_MS, STATES, ERR_ABORTED, verdict, heard, slept, retryable, loader, onAnyDisplay };
