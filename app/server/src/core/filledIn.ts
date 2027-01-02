import type { AppSetup } from '@ws/shared';
import type { SetupDef } from '@lazywhale/plugin-sdk';
import { config } from '../config.ts';
import { pick, tr } from '../i18n.ts';
import { getSettings, keepFilled } from '../settings.ts';
import { type App, appOf } from './connectorList.ts';

/*
 * What an app needs to know about the user before it can be read (Slack: their member ID), filled in on the Connectors
 * page (docs/CONNECTORS.md). A plugin says what it needs in its manifest (`setup`); only the values below can be asked for.
 * What was filled in on the page wins over the config file.
 */
const VALUES: Record<string, () => string> = { 'me.email': () => config.me.email, 'me.slackUserId': () => config.me.slackUserId };
export const isFillable = (key: string) => Object.hasOwn(VALUES, key);
/** The value as the plugins get it. */
export const filledIn = (key: string): string => getSettings().filled[key] || VALUES[key]!();

/** The part of a text that is the value (an ID out of a pasted link), or null. */
function valueIn(d: SetupDef, v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return (s && s.length <= 300 && new RegExp(d.pattern).exec(s)?.[0]) || null;
}
export const setupOf = (a: App): AppSetup[] => a.setup.map((d) => ({ key: d.key, title: pick(d.title), steps: (d.steps ?? []).map((t) => pick(t)), example: d.example, value: valueIn(d, filledIn(d.key)) }));
/** Something is still missing: there is no use in looking. */
export const needsSetup = (app: string): boolean => !!appOf(app)?.setup.some((d) => !valueIn(d, filledIn(d.key)));

/** Keeps what the user typed for an app. All of it has to be usable, or nothing is kept. */
export function fillIn(a: App, typed: Record<string, unknown>): void {
  const out: Record<string, string> = {};
  for (const d of a.setup) {
    if (!Object.hasOwn(typed, d.key)) continue;
    const v = valueIn(d, typed[d.key]);
    if (!v) throw new Error(tr('connections.thatIsNotOne', { title: pick(d.title), example: d.example }));
    out[d.key] = v;
  }
  if (Object.keys(out).length) keepFilled(out);
}
