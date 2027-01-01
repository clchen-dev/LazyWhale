/*
 * Who is looking at LazyWhale: each open /ws connection says what it is (a LazyWhale page or the pet window) and whether it is
 * visible, when it connects and whenever that changes. Background work slows down while no page is visible
 *: the pet window alone does not count as someone reading.
 */
type Kind = 'page' | 'pet';
const clients = new Map<object, { kind: Kind; visible: boolean }>();
const listeners = new Set<(looking: boolean) => void>();
let was = false;

const check = () => {
  const now = looking();
  if (now === was) return;
  was = now;
  for (const f of listeners) { try { f(now); } catch { /* a listener's own problem */ } }
};

/** A connection opened (a page until it says otherwise, visible until it says otherwise). */
export function connected(socket: object) { clients.set(socket, { kind: 'page', visible: true }); check(); }
export function described(socket: object, kind: Kind, visible: boolean) { clients.set(socket, { kind, visible }); check(); }
export function disconnected(socket: object) { clients.delete(socket); check(); }
/** LazyWhale pages open and visible. */
export const visiblePages = () => [...clients.values()].filter((c) => c.kind === 'page' && c.visible).length;
export const looking = () => visiblePages() > 0;
/** Called when someone starts or stops looking. */
export function onLooking(f: (looking: boolean) => void) { listeners.add(f); return () => { listeners.delete(f); }; }
