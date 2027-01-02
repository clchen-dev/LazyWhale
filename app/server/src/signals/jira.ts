import { RateLimited, SignInNeeded } from '@lazywhale/plugin-sdk';
import { existsSync, readFileSync } from 'node:fs';
import { config } from '../config.ts';
import { run } from '../sh.ts';
import type { IssueFacts } from './jiraClaude.ts';
import { priorityRank } from '@ws/shared';
import { logger } from '../core/log.ts';

const log = logger('jira-read');

export type JiraVia = 'api' | 'claude';
let viaCache: { via: JiraVia; at: number } | null = null;
/** Which way Jira is read now: signals.jiraVia, or with 'auto' the token when one is set up, else the connector. */
export async function via(): Promise<JiraVia> {
  const want = config.signals.jiraVia;
  if (want === 'api' || want === 'claude') return want;
  if (viaCache && Date.now() - viaCache.at < 10 * 60_000) return viaCache.via;
  let v: JiraVia = 'claude';
  try {
    await readToken();
    v = 'api';
    problem = null;
  } catch (e) {
    v = 'claude';
    // No token set up at all is the normal connector case. A token that is there but could not be read is not: say
    // why once in the log, and on the Jira and Confluence chips (tokenProblem).
    const why = (e as TokenError).setUp ? (e as Error).message : null;
    if (why && why !== problem) log.warn(`Jira: ${why}; reading Jira through Claude Code's Atlassian connector instead`);
    problem = why;
  }
  viaCache = { via: v, at: Date.now() };
  return v;
}
type TokenError = Error & { setUp?: boolean };
let problem: string | null = null;
/** With jiraVia 'auto': why a Jira token that is set up could not be read (so the connector is used), else null. */
export const tokenProblem = (): string | null => (config.signals.jiraVia === 'auto' ? problem : null);
/** For a test, and after a token is saved: decide again on the next read. */
export const forgetVia = () => { viaCache = null; };

/*
 * Jira, two ways (signals.jiraVia):
 * - 'api': REST v3 with the user's own API token (Basic auth: me.email + token). The token comes from the file
 *   signals.jiraTokenFile (default ~/.config/lazywhale/secrets/jira-token, mode 600; the older ~/.local/state/moss/jira-token still works) when it has one, else from the Keychain
 *   item signals.jiraKeychain. A look is two searches, ~0.4 s each, no Claude call.
 * - 'claude': Claude Code's own Atlassian connector (jiraClaude.ts), so no token is made or stored. Each read is a
 *   short Claude call, so signals come at most every signals.jiraClaudeEveryMin and ticket reads are batched.
 * - 'auto' (the default): the token when one is set up, else the connector; checked again every 10 minutes, so saving
 *   or removing a token takes effect without a restart.
 * Everything else in LazyWhale reads Jira through `ticketFacts` and `priorities`, which pick the way; what is new there,
 * the plugins read (plugins/jira, plugins/confluence, through core/appReads.ts). Only the Confluence part of the voice
 * dictionary and REST-only details call `api` directly.
 */

let token: string | null = null;
let tokenFrom = '';

/** Read on the first Jira call and again after a 401, so a replaced token is picked up without a restart. */
async function readToken(): Promise<{ value: string; from: string }> {
  const file = config.signals.jiraTokenFile;
  // A file that is there but cannot be read (permissions, a folder) falls through to the Keychain; the error says why.
  let fileError = '';
  const fileThere = existsSync(file);
  if (fileThere) {
    try {
      const value = readFileSync(file, 'utf8').trim();
      if (value) return { value, from: file };
      fileError = ` (${file} is empty)`;
    } catch (e) { fileError = ` (${file}: ${(e as Error).message})`; }
  }
  // Without a name of your own: lazywhale-jira, or moss-jira, its older name.
  const items = config.signals.jiraKeychain ? [config.signals.jiraKeychain] : ['lazywhale-jira', 'moss-jira'];
  const ask = (s: string) => run('security', ['find-generic-password', '-s', s, '-a', config.me.email, '-w'], { timeoutMs: 10_000 });
  let item = items[0]!, r = await ask(item);
  if (r.code === 44 && items[1]) { const older = await ask(items[1]); if (older.code !== 44) { r = older; item = items[1]; } }
  if (r.code !== 0 || !r.stdout.trim()) {
    // Exit 44: the Keychain has no such item. Any other failure (a locked Keychain, a timeout) may hide a token.
    const keychainError = r.code !== 0 && r.code !== 44 ? ` (Keychain: ${(r.stderr.trim() || `exit ${r.code}`).slice(0, 120)})` : '';
    const e: TokenError = new Error(`No Jira API token: save it to ${file} (chmod 600) or the Keychain item ${item}${fileError}${keychainError}`);
    e.setUp = fileThere || !!keychainError;
    throw e;
  }
  return { value: r.stdout.trim(), from: `the Keychain item ${item}` };
}

async function auth(): Promise<string> {
  if (!config.me.email) throw new Error('No me.email in lazywhale.config.json');
  if (!config.signals.jiraSite) throw new SignInNeeded('No signals.jiraSite in lazywhale.json (for example your-team.atlassian.net)');
  if (!token) {
    const t = await readToken();
    token = t.value;
    tokenFrom = t.from;
  }
  return 'Basic ' + Buffer.from(`${config.me.email}:${token}`).toString('base64');
}

/** `signal`: the watch hub's look; a look stopped at its deadline stops its request too. */
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const Authorization = await auth();
    const res = await fetch(`https://${config.signals.jiraSite}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
    });
    if (res.ok) return (await res.json()) as T;
    // Jira says how long to wait. A short wait is waited here; a longer one is the hub's (hub.ts).
    const wait = res.status === 429 ? Number(res.headers.get('retry-after')) || 5 : 5;
    if ((res.status === 429 || res.status >= 500) && attempt === 0 && wait <= 10) { await new Promise((r) => setTimeout(r, wait * 1000)); continue; }
    if (res.status === 429) throw new RateLimited(`Jira: rate limited (retry after ${res.headers.get('retry-after') ?? '?'} s)`, Number(res.headers.get('retry-after')));
    if (res.status === 401) { token = null; throw new SignInNeeded(`Jira API token rejected (401): replace it in ${tokenFrom}`); }
    throw Object.assign(new Error(`Jira ${res.status} on ${path.split('?')[0]}: ${(await res.text()).slice(0, 200)}`), { status: res.status });
  }
}

/** Jira's "2026-11-03T09:12:33.123+0000" → ISO. */
const iso = (s: unknown) => new Date(String(s).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')).toISOString();

/** The Jira priority of each key (name and rank, 1 = most urgent); a key Jira does not know or show is left out. */
export async function priorities(keys: string[]): Promise<Map<string, { name: string; rank: number }>> {
  const out = new Map<string, { name: string; rank: number }>();
  for (const [k, f] of await ticketFacts(keys)) if (f?.priority) out.set(k, { name: f.priority, rank: priorityRank(f.priority) });
  return out;
}

/** Plain text of an ADF body; mentions keep their display text. */
export function adfText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: string; text?: string; attrs?: { text?: string }; content?: unknown[] };
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'mention') return n.attrs?.text ?? '@someone';
  if (n.type === 'hardBreak') return '\n';
  const inner = (n.content ?? []).map(adfText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(n.type ?? '') ? inner + '\n' : inner;
}
/**
 * Facts about tickets (summary, status, priority, assignee, type; the description and your last comment when asked), the way `via` says.
 * A key Jira does not know is null; one that could not be read (the network, a sign-in that ended) is not in the answer.
 */
export async function ticketFacts(keys: string[], opts: { text?: boolean; myComments?: boolean; /** 'user': a page waits on it. */ llm?: 'user' | 'background' } = {}): Promise<Map<string, IssueFacts | null>> {
  if (await via() === 'claude') return (await import('./jiraClaude.ts')).issues(keys, opts);
  const out = new Map<string, IssueFacts | null>();
  const todo = [...new Set(keys)].filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k)).slice(0, 60);
  const one = async (k: string) => {
    try {
      const fields = ['summary', 'status', 'priority', 'assignee', 'issuetype', ...(opts.text ? ['description'] : [])];
      const j = await api<{ key: string; fields: { summary: string; status?: { name: string; statusCategory?: { key: string } }; priority?: { name: string } | null; assignee?: { displayName: string } | null; issuetype?: { name: string }; description?: unknown } }>(`/rest/api/3/issue/${k}?fields=${fields.join(',')}`);
      const f = j.fields;
      const facts: IssueFacts = { key: j.key, summary: f.summary, status: f.status?.name ?? null, statusCategory: f.status?.statusCategory?.key ?? null, priority: f.priority?.name ?? null, assignee: f.assignee?.displayName ?? null, type: f.issuetype?.name ?? null };
      if (opts.text) facts.text = adfText(f.description).replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
      if (opts.myComments) {
        const c = await api<{ comments: { author?: { accountId?: string }; created: string }[] }>(`/rest/api/3/issue/${k}/comment?orderBy=-created&maxResults=20`);
        facts.myLastCommentAt = c.comments.filter((x) => x.author?.accountId === config.me.jiraAccountId).map((x) => iso(x.created)).sort().at(-1) ?? null;
      }
      out.set(k, facts);
    } catch (e) { if ((e as { status?: number }).status === 404) gone.push(k); }
  };
  const gone: string[] = [];
  for (let i = 0; i < todo.length; i += 6) await Promise.all(todo.slice(i, i + 6).map(one));
  // Jira also says "not found" to someone it does not know: believed only when it knows who asks.
  if (gone.length && (out.size || await api('/rest/api/3/myself').then(() => true, () => false))) for (const k of gone) out.set(k, null);
  return out;
}
