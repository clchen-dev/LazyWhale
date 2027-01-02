import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Leaving } from '@ws/shared';
import { broadcast } from '../bus.ts';
import { config } from '../config.ts';
import { logger } from './log.ts';

const log = logger('leaving');

/*
 * Before the server stops, it tells the open pages why, so they can say "starting the new version" and not "lost the
 * link". A page that hears nothing (a crash, no network) says the link is lost.
 */
const MARK = 'UPDATING', FRESH_MS = 2 * 60_000;
let said: Leaving | null = null;

/** scripts/stable.sh leaves the mark in the program's folder just before it stops the server for a new copy. */
export function whyLeaving(root = config.root, at = Date.now()): Leaving {
  const mark = join(root, MARK);
  return existsSync(mark) && at - statSync(mark).mtimeMs < FRESH_MS ? 'update' : 'restart';
}

/**
 * Runs the steps of a stop one after the other, for at most `ms` in all, then `end`. A session's long wait keeps its
 * connection open for hours: without the limit the old server stays beside the new one, on the same database.
 */
export async function stopWithin(ms: number, steps: (() => unknown)[], end: () => void) {
  const limit = new Promise<void>((ok) => { setTimeout(ok, ms); });
  const all = (async () => { for (const s of steps) { try { await s(); } catch (e) { log.warn(`stopping: ${(e as Error).message}`); } } })();
  await Promise.race([all, limit]);
  end();
}

/** The Mac app's own folder, when it started this server. */
let beside: string | null = null;
/** The app's menu and messages are in LazyWhale's language: it reads this file (app/mac/src/words.rs). */
export function tellAppLanguage(lang: string) {
  if (!beside) return;
  try { writeFileSync(join(beside, 'language'), lang); } catch (e) { log.warn(`the app is not told the language: ${(e as Error).message}`); }
}

/**
 * "Quit" in the Mac app (app/mac/src/main.rs quit_tasks): the app that started this server writes `quit` to its input. A
 * plain stop (an update, a restart) leaves the tasks running in tmux; this one ends them first. The file the app named in
 * LAZYWHALE_APP is written at once, so the app knows that this version understands it and waits for the end.
 */
export function onAppQuit(input: NodeJS.ReadableStream, quit: () => void, env = process.env) {
  const heard = env.LAZYWHALE_APP;
  if (!heard) return;
  delete env.LAZYWHALE_APP; // not for what LazyWhale starts
  beside = dirname(heard);
  createInterface({ input }).on('line', (l) => {
    if (l.trim() !== 'quit') return;
    try { writeFileSync(heard, ''); } catch (e) { log.warn(`the app is not told: ${(e as Error).message}`); }
    quit();
  });
}

/** Said once: what an update said stands when the stop follows. */
export function sayLeaving(why: Leaving = whyLeaving()) {
  if (said) return;
  said = why;
  broadcast({ type: 'leaving', why });
}
