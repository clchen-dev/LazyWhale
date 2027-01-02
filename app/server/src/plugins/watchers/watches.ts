import { WATCH_EVERY, type AppConnection, type WatchHealth, type WatchId, type WatchItem } from '@ws/shared';
import { atLeast, lentApps, partOf, readsOf, watchTitle } from '../../core/connectorList.ts';
import { pick } from '../../i18n.ts';
import { getSettings, watchOn } from '../../settings.ts';
import { listConnections } from './connections.ts';
import { cadenceRangeMs, watched } from './watchers.ts';

/*
 * Settings → Message watcher (docs/CONNECTORS.md): what it looks at, each with its own switch and how often. Whether the
 * app behind it can be reached is the Connectors page's business (connections.ts); turning a line off only stops the looks.
 */

export function itemsOf(rows: AppConnection[], health: WatchHealth[], at = new Date()): WatchItem[] {
  const picked = getSettings().watchEvery;
  // A mailbox nobody connected has nothing to look at; a connector that is not added yet is listed, with the way to it.
  return rows.filter((r) => !(r.connect && r.state === 'none')).flatMap((r) => r.parts.flatMap((p): WatchItem[] => {
    const part = partOf(p.id);
    if (!part?.watch) return [];
    const h = health.find((x) => x.source === p.id), least = atLeast(part, r.via.kind === 'claude'), range = cadenceRangeMs(p.id, at, 0);
    const choices = WATCH_EVERY.filter((m) => m >= least), every = picked[p.id] ?? 0, min = Math.max(least, range.min / 60_000);
    const title = watchTitle(part);
    return [{
      id: p.id, title: pick(title), reads: p.reads,
      app: r.id, appName: r.name, appState: p.on ? r.state : 'off', signedOut: r.signedOut, part: p.named ? p.title : null, on: watchOn(getSettings(), p.id),
      // Picked when it was read another way, and too fast for this one: what it comes to.
      every: !every || choices.includes(every) ? every : choices[0] ?? 0, choices, costs: r.via.kind === 'claude',
      auto: { min, max: Math.max(min, range.max / 60_000) },
      lastOkAt: h?.lastOkAt ?? null, nextAt: watched(p.id) && h?.state !== 'off' ? h?.nextAt ?? null : null, running: h?.running ?? false,
      error: h?.state === 'down' || h?.state === 'retrying' ? h.error : null, problem: h?.problem ?? null,
    }];
  }));
}

/** The apps of the agents' accounts, in the shape of the rows above: each account is one, in order as far as its own sign-in goes. */
const lentRows = (): AppConnection[] => lentApps().map((a) => ({
  id: a.id, name: pick(a.title), category: a.category, state: 'ok', signedOut: false, account: a.lentBy ?? null, via: { kind: 'claude', text: '' }, text: null, detail: null, fixUrl: null, fixCommand: null, lastOkAt: null, connect: null, setup: [], manageUrl: null,
  parts: a.parts.map((p) => ({ id: p.id, title: pick(p.title), named: true, reads: readsOf(p).map(pick), on: true, watched: watched(p.id) })),
}));
export const listWatches = async (health: WatchHealth[]) => itemsOf([...await listConnections(health), ...lentRows()], health);
