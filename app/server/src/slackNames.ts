import { config, ME } from './config.ts';
import { db, kv } from './db.ts';
import { tr } from './i18n.ts';

/*
 * Slack ids (U…, W…, C…, G…, D…) into the names people know, for what the page shows: action titles and briefs, cards,
 * signals, timelines, LazyWhale's chat. `names()` is synchronous and only uses what is cached; `warmSlackNames()` looks the
 * missing ids up with the Slack Web API (the user token of slackVia "api"; channels by search when the token has no
 * channels:read) and is called where new text comes in.
 * What is sent to Slack is never rewritten: a payload keeps its <@U…> mentions.
 */

const PEOPLE = 'signals.slack.people';            // { id: { name, bot } }
const CHANNELS = 'slack.channels';                 // { id: { name, dm? } }  dm = the other person's name
type People = Record<string, { name: string; bot: boolean }>;
type Channels = Record<string, { name: string; dm?: boolean }>;

const MENTION = /<@([UW][A-Z0-9]{6,})(?:\|([^>]*))?>/g;
const CHANNEL = /<#([CG][A-Z0-9]{6,})(?:\|([^>]*))?>/g;
// A bare id, not inside a URL or a longer word.
const BARE = /(?<![\w/.=-])([UWCGD][A-Z0-9]{8,12})(?![\w/])/g;

// Parsed once and kept until the stored value changes: names() runs for every string the page is sent.
let peopleMemo: People | null = null;
let channelsMemo: Channels | null = null;
kv.onSet(PEOPLE, () => { peopleMemo = null; });
kv.onSet(CHANNELS, () => { channelsMemo = null; });
const people = () => (peopleMemo ??= kv.get<People>(PEOPLE) ?? {});
const channels = () => (channelsMemo ??= kv.get<Channels>(CHANNELS) ?? {});

/** Slack display names can carry zero-width characters ("ana.\u200byang"). */
const clean = (s: string) => s.replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();

function channelLabel(c: { name: string; dm?: boolean }) { const n = clean(c.name); return c.dm ? tr('slackNames.dmWith', { n }) : `#${n}`; }

/** The text with every Slack id it can name replaced; unknown ids stay as they are. */
export function names(text: string): string;
export function names(text: string | null): string | null;
export function names(text: string | null): string | null {
  if (!text || !/[UWCGD][A-Z0-9]{6,}/.test(text)) return text;
  const p = people(), c = channels();
  return text
    // "私信 D…" / "DM to D…" (the gate's action title) reads "私信 Lee Park", not "私信 和 Lee Park 的私信".
    .replace(/(私信|DM to) (D[A-Z0-9]{8,12})(?![\w/])/g, (m, w: string, id: string) => (c[id]?.dm ? `${w} ${clean(c[id].name)}` : m))
    .replace(MENTION, (m, id: string, label?: string) => `@${clean(p[id]?.name ?? (label || id))}`)
    .replace(CHANNEL, (m, id: string, label?: string) => c[id] ? channelLabel(c[id]) : `#${label || id}`)
    .replace(BARE, (m, id: string) => (id[0] === 'U' || id[0] === 'W') ? (p[id] ? `@${clean(p[id].name)}` : m) : c[id] ? channelLabel(c[id]) : m);
}

const missed = new Set<string>();

/** People a look at Slack already knows the names of: no lookup needed. */
export function rememberPeople(list: People) {
  const p = people();
  let added = false;
  for (const [id, x] of Object.entries(list)) if (typeof x?.name === 'string' && (p[id]?.name !== x.name || p[id]?.bot !== !!x.bot)) { p[id] = { name: x.name, bot: !!x.bot }; added = true; }
  if (added) kv.set(PEOPLE, p);
}

/** Channels the Slack poll already saw (search results carry names, and a DM's other person): no lookup needed. */
export function rememberChannels(list: { id: string; name?: string; dmWith?: string | null }[]) {
  const c = channels();
  let added = false;
  for (const x of list) {
    const next = x.dmWith ? { name: clean(x.dmWith), dm: true } : x.name ? { name: clean(x.name) } : null;
    if (next && (c[x.id]?.name !== next.name)) { c[x.id] = next; added = true; }
  }
  if (added) kv.set(CHANNELS, c);
}

/** A one-to-one DM's other person, from the DM messages LazyWhale already has: the author who is not the user. */
function dmPartner(id: string): string | null {
  const r = db.prepare("SELECT author FROM signals WHERE id LIKE ? AND author IS NOT NULL AND author NOT IN (?, ?) ORDER BY at DESC LIMIT 1")
    .get(`slack:${id}/%`, ME, config.me.short) as { author: string } | undefined;
  return r?.author ? clean(r.author) : null;
}

/** Looks up the Slack ids in these texts that have no name yet. Quiet on failure (no token, rate limit). */
export async function warmSlackNames(...texts: (string | null | undefined)[]) {
  const ids = new Set<string>();
  for (const t of texts) if (t) for (const re of [MENTION, CHANNEL, BARE]) for (const m of t.matchAll(re)) ids.add(m[1]);
  const p = people(), c = channels();
  const todo = [...ids].filter((id) => !p[id] && !c[id] && !missed.has(id));
  if (!todo.length) return;
  const { slackApi } = await import('./signals/slackApi.ts');
  let pa = false, ca = false;
  const person = async (id: string) => {
    if (p[id]) return p[id].name;
    const r = await slackApi<{ user: { real_name?: string; name?: string; is_bot?: boolean; profile?: { display_name?: string } } }>('users.info', { user: id });
    p[id] = { name: clean(r.user.real_name || r.user.profile?.display_name || r.user.name || id), bot: !!r.user.is_bot }; pa = true;
    return p[id].name;
  };
  for (const id of todo.slice(0, 40)) {
    try {
      if (id[0] === 'U' || id[0] === 'W') await person(id);
      else if (id[0] === 'D' && dmPartner(id)) { c[id] = { name: dmPartner(id)!, dm: true }; ca = true; }
      else {
        try {
          const r = await slackApi<{ channel: { name?: string; is_im?: boolean; user?: string } }>('conversations.info', { channel: id });
          c[id] = r.channel.is_im && r.channel.user ? { name: await person(r.channel.user), dm: true } : { name: r.channel.name || id }; ca = true;
        } catch (e) {
          // The user token may have no channels:read (only search:read, users:read): one message found in the channel
          // carries its name.
          if (!/missing_scope/.test((e as Error).message) || id[0] === 'D') throw e;
          const r = await slackApi<{ messages: { matches: { channel: { id: string; name?: string } }[] } }>('search.messages', { query: `in:<#${id}>`, count: 1 });
          const ch = r.messages.matches.find((m) => m.channel.id === id)?.channel;
          if (!ch?.name) throw new Error('not found');
          c[id] = { name: ch.name }; ca = true;
        }
      }
    } catch { missed.add(id); }
  }
  if (pa) kv.set(PEOPLE, p);
  if (ca) kv.set(CHANNELS, c);
}
