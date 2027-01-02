/**
 * How long LazyWhale waits between two looks at a terminal, before it tries again or before it gives up. A test sets
 * LAZYWHALE_PACE (0.1: ten times as fast) so that it does not sit through them; in use it is never set.
 */
const factor = Number(process.env.LAZYWHALE_PACE);
const PACE = factor > 0 && factor < 1 ? factor : 1;

export const paced = (ms: number): number => (PACE === 1 ? ms : Math.max(5, Math.round(ms * PACE)));
export const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, paced(ms)));
