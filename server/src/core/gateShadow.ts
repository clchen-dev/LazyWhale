import type { GateShadow, GateShadowDiff } from '@ws/shared';
import { config } from '../config.ts';
import { kv, now } from '../db.ts';
import type { Classified } from './classify.ts';

/*
 * Shadow mode for the gate's new classifier. Until the switch, every tool
 * call is classified twice: by the classifier from before the adapters (it decides) and by the action adapters. The
 * answers are compared on what matters to the gate: the decision (allow, hold, refuse), the neutral class, and for a
 * held call also the target, the adapter, the payload and the command (they make the card and the fingerprint an earlier
 * approval is matched by). A difference names the parts that differ, never their text. Counts and the last differences show on /machine; the switch to the adapters waits for two days without an
 * unexpected difference. A difference keeps the tool name and the two answers, never the text the call sends.
 *
 * Counted in memory and written to kv `gate.shadow` at most once a minute, and at once on a difference (rare).
 */

const KEY = 'gate.shadow';
const KEEP = 30;
const FLUSH_MS = 60_000;

const empty = (): GateShadow => ({ since: now(), compared: 0, same: 0, diffs: 0, expected: 0, last: [] });
let state: GateShadow | null = null;
let dirtyAt = 0;

function load(): GateShadow {
  if (state) return state;
  try { state = { ...empty(), ...(kv.get<GateShadow>(KEY) ?? {}) }; } catch { state = empty(); }
  return state;
}
function save() {
  kv.set(KEY, state);
  dirtyAt = 0;
}

const answer = (c: Classified) => (c.decision === 'allow' ? 'allow' : `${c.decision}:${c.actionClass}`);

/**
 * A difference the adapters make on purpose: a connector write no adapter claims is now held as unknown.write (it was
 * let through before). Counted apart, so the switch is judged on the unexpected ones.
 */
const intended = (old: Classified, fresh: Classified) => old.decision === 'allow' && fresh.actionClass === 'unknown.write';

export function noteShadow(tool: string, task: string | null, old: Classified, fresh: Classified, at = Date.now()) {
  const s = load();
  s.compared++;
  // An adapter where the old classifier knew none (it only adds the card's link) is not a difference.
  const fields = old.decision === 'allow' ? [] : (['target', 'adapter', 'payload', 'command'] as const)
    .filter((k) => (old[k] ?? null) !== (fresh[k] ?? null) && !(k === 'adapter' && old.adapter == null));
  const same = answer(old) === answer(fresh) && !fields.length;
  if (same) {
    s.same++;
    if (!dirtyAt) dirtyAt = at;
    if (at - dirtyAt >= FLUSH_MS) save();
    return;
  }
  const d: GateShadowDiff = {
    at: new Date(at).toISOString(), tool, task, expected: intended(old, fresh),
    legacy: { answer: answer(old), target: old.target ?? null, adapter: old.adapter }, adapters: { answer: answer(fresh), target: fresh.target ?? null, adapter: fresh.adapter },
    ...(fields.length ? { fields: [...fields] } : {}),
  };
  if (d.expected) s.expected++; else s.diffs++;
  s.last = [d, ...s.last].slice(0, KEEP);
  save();
}

/** What /machine shows, with the classifier that decides now (gate.classifier), so the page words the panel from it. */
export function shadowStatus(): GateShadow {
  if (dirtyAt) save();
  return { ...load(), classifier: config.gate.classifier };
}

/** Starts the count again (after a classifier fix): the two days are measured from here. */
export function resetShadow() {
  state = empty();
  save();
}
