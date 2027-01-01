/*
 * One limit for every one-shot model call LazyWhale makes in the background. Each
 * `claude -p` is a whole Claude Code process (about 200 MB), and watchers, digests, briefs and summaries could start
 * many at once. A background call waits for one of MAX slots, first come first served. A call someone is waiting on
 * (the chat, voice cleanup, a permission a session is blocked on) never waits; it is counted but takes no slot.
 * A waiting call whose signal aborts (the watch hub's deadline) leaves the line without running.
 */
export type LlmPriority = 'user' | 'background';

let max = 2;
const running: Record<LlmPriority, number> = { user: 0, background: 0 };
const waiting: { go: () => void; signal?: AbortSignal; onAbort?: () => void }[] = [];

export const setLlmSlots = (n: number) => { max = Math.max(1, Math.floor(n)); drain(); };
export const llmState = () => ({ user: running.user, background: running.background, waiting: waiting.length, max });

function drain() {
  while (running.background < max && waiting.length) {
    const w = waiting.shift()!;
    if (w.signal && w.onAbort) w.signal.removeEventListener('abort', w.onAbort);
    running.background++;
    w.go();
  }
}

/** Runs `f` when the priority allows: at once for 'user', in a slot for 'background'. */
export async function withLlmSlot<T>(priority: LlmPriority, f: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (priority === 'user') {
    running.user++;
    try { return await f(); } finally { running.user--; }
  }
  if (signal?.aborted) throw new Error('aborted before it started');
  if (running.background >= max) {
    await new Promise<void>((resolve, reject) => {
      const w: (typeof waiting)[number] = { go: resolve, signal };
      if (signal) {
        w.onAbort = () => { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1); reject(new Error('aborted while waiting for a model slot')); };
        signal.addEventListener('abort', w.onAbort, { once: true });
      }
      waiting.push(w);
    });
  } else running.background++;
  try { return await f(); } finally { running.background--; drain(); }
}
