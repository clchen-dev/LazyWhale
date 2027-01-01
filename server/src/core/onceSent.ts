/**
 * A message from the page into a task, once. Delivery can take a minute (a sleeping session wakes first), and a browser
 * may drop the request before the answer (Safari after 60 s; a Mac that sleeps). The page gives each message an id; when
 * the connection broke it asks again with that id only, and gets the outcome of the delivery already under way. It never
 * sends the words twice, and puts them back in the box only when they really did not go in.
 */
const KEEP_MS = 10 * 60_000;
const sends = new Map<string, Promise<unknown>>();

/** Runs `send` for a new id; the same id again gets the same outcome. Without an id it just runs. */
export function once(id: string | null | undefined, send: () => Promise<unknown>): Promise<unknown> {
  if (!id) return send();
  const had = sends.get(id);
  if (had) return had;
  const p = send();
  sends.set(id, p);
  const later = () => { setTimeout(() => sends.delete(id), KEEP_MS).unref(); };
  p.then(later, later);
  return p;
}

/** The delivery with this id, or undefined when this server never got it (or was started again since). */
export const outcomeOf = (id: string): Promise<unknown> | undefined => sends.get(id);
