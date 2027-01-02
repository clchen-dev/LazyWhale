/** The longest one request waits: Node's fetch gives up on a request that says nothing for 300 seconds. */
export const STEP_S = 240;

/**
 * Waits up to `seconds` for an answer, in requests short enough to come back. `ask` makes one that waits at most this
 * long; it is called once more when the time is up in the middle, and never again once it says it is over.
 */
export async function inSteps<T>(seconds: number, ask: (waitSeconds: number) => Promise<T>, over: (r: T) => boolean, step = STEP_S): Promise<T> {
  const end = Date.now() + seconds * 1000;
  let r = await ask(Math.min(seconds, step));
  for (let left = (end - Date.now()) / 1000; !over(r) && left > 0.5; left = (end - Date.now()) / 1000) r = await ask(Math.min(Math.ceil(left), step));
  return r;
}
