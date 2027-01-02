import type { Connection, Health } from '@ws/shared';
import { tr } from './i18n';

/** The services in the connections panel, in its order. A connection's `of` names the one it belongs under. */
const SERVICES: [string, string][] = [['network', ''], ['ai', ''], ['github', 'GitHub'], ['slack', 'Slack'], ['gmail', 'Gmail'], ['atlassian', 'Atlassian']];

export interface ConnGroup {
  id: string;
  name: string;
  /** The worst state of its own check and of everything under it. */
  state: Health['state'];
  /** Its own check (signed in, connector connected); a service without one shows only what is under it. */
  own: Connection | null;
  items: Connection[];
}

const RANK: Record<Health['state'], number> = { ok: 0, off: 0, unknown: 1, bad: 2 };
const worst = (list: Connection[]) => list.reduce<Health['state']>((w, c) => (RANK[c.health.state] > RANK[w] ? c.health.state : w), 'ok');

/** The flat list of checks as services with their checks under them. One that names no service stands alone, last. */
export function groupConnections(list: Connection[]): ConnGroup[] {
  const known = SERVICES.flatMap(([id, name]) => {
    const all = list.filter((c) => c.of === id);
    return all.length ? [{ id, name: id === 'network' ? tr('reach.internet') : id === 'ai' ? tr('reach.aiServices') : name, state: worst(all), own: all.find((c) => c.own) ?? null, items: all.filter((c) => !c.own) }] : [];
  });
  const rest = list.filter((c) => !SERVICES.some(([id]) => id === c.of));
  return [...known, ...rest.map((c) => ({ id: c.name, name: c.name, state: c.health.state, own: c, items: [] }))];
}
