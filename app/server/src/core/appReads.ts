import { config } from '../config.ts';
import { claudeJson } from '../signals/claudeJson.ts';
import { requireConnector, type ConnectorId } from '../signals/connectors.ts';
import { slackApi, slackViaApi } from '../signals/slackApi.ts';
import { api as atlassian, via as atlassianVia } from '../signals/jira.ts';
import { lookingNow } from './appConnectors.ts';
import { readBox, type BoxId } from './mailbox.ts';

/*
 * How a plugin reads the app it connects (docs/CONNECTIONS.md): LazyWhale makes the read, so the plugin never holds a
 * login. The plugin says what it wants to know; which tools, which model and how long are set here, by app.
 */

type Via = 'token' | 'claude';
interface Reader {
  /** The claude.ai connector it is read through; none for an app never read through Claude. */
  connector?: ConnectorId; label: string; tools: () => string[]; model: () => string; effort?: 'low'; timeoutMs?: number;
  /** Said before the plugin's own prompt. */
  lead?: () => string;
  /** Without it, the app is only read through Claude. `gets`, `posts`: every path a plugin may read there, whole. */
  token?: { on: () => Promise<boolean>; gets: RegExp[]; posts: RegExp[]; read: (path: string, body: unknown, signal: AbortSignal) => Promise<unknown> };
}
/** What a page of an app's answer carries that no plugin reads, and that can be larger than all the rest: left out, so that a page fits in one answer to the plugin. */
const SLACK_BULK = new Set(['blocks', 'files', 'previous', 'next', 'previous_2', 'next_2']);
const MAX_HTML = 60_000;
const slim = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x: unknown) => (SLACK_BULK.has(k) ? undefined : x)));
const shortBodies = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x: unknown) => (k === 'value' && typeof x === 'string' ? x.slice(0, MAX_HTML) : x)));

const slackToken = {
  on: slackViaApi, posts: [], gets: [/^\/api\/(search\.messages|conversations\.history|conversations\.replies|users\.info|auth\.test)$/],
  read: async (path: string, _body: unknown, signal: AbortSignal) => { const u = new URL(path, 'https://slack.invalid'); return slim(await slackApi(u.pathname.slice('/api/'.length), Object.fromEntries(u.searchParams), signal)); },
};
const atlassianReader = (label: string, gets: RegExp[], posts: RegExp[] = []): Reader => ({
  connector: 'atlassian', label: `${label} through Claude Code's Atlassian connector`, tools: () => config.signals.jiraTools, model: () => config.signals.jiraModel, timeoutMs: 240_000,
  lead: () => `The Atlassian connector may take a few seconds to connect; if its tools aren't listed yet, load them with ToolSearch and try again. Use whichever Atlassian connector is available, with cloudId "${config.signals.jiraSite}". Read only: never create, edit, comment or transition anything.\n\n`,
  token: { on: async () => (await atlassianVia()) === 'api', gets, posts, read: async (path, body, signal) => shortBodies(await atlassian(path, body, signal)) },
});
const slackReader: Reader = { connector: 'slack', label: "Slack through Claude Code's Slack connector", tools: () => ['mcp__claude_ai_Slack__slack_search_public_and_private', 'mcp__claude_ai_Slack__slack_read_thread', 'ToolSearch'], model: () => config.signals.slackModel, effort: 'low', token: slackToken };
/** A mailbox read over IMAP, never through Claude (core/mailbox.ts). */
const boxReader = (id: BoxId): Reader => ({ label: id, tools: () => [], model: () => '', token: { on: async () => true, gets: [/^\/(address|me|mail|text)$/], posts: [], read: (path, _body, signal) => readBox(id, path, signal) } });
const READERS: Record<string, Reader> = {
  slack: slackReader,
  // Every message of a channel: a model's answer would leave some out, so only with a key.
  channels: { ...slackReader, tools: () => [] },
  gmail: { connector: 'gmail', label: "Gmail through Claude Code's Gmail connector", tools: () => config.signals.gmailTools, model: () => config.signals.gmailModel, timeoutMs: 240_000 },
  mygmail: boxReader('mygmail'), qqmail: boxReader('qqmail'),
  // A search is a POST there; it changes nothing.
  jira: atlassianReader('Jira', [/^\/rest\/api\/3\/myself$/, /^\/rest\/api\/3\/issue\/[A-Z][A-Z0-9]+-\d+\/comment$/], [/^\/rest\/api\/3\/search\/jql$/]),
  confluence: atlassianReader('Confluence', [/^\/wiki\/rest\/api\/content\/search$/, /^\/wiki\/rest\/api\/user\/current$/]),
};
const readerOf = (id: string): Reader => {
  const r = Object.hasOwn(READERS, id) ? READERS[id] : undefined;
  if (!r) throw new Error(`LazyWhale does not read ${id} for a plugin`);
  return r;
};
const MAX_PROMPT = 50_000;

export const viaOf = async (id: string): Promise<Via> => (await readerOf(id).token?.on() ? 'token' : 'claude');

/** One read of the app's own API with the user's key. */
export async function getApp(id: string, path: unknown, body: unknown, signal: AbortSignal): Promise<unknown> {
  const t = readerOf(id).token;
  if (!t) throw new Error(`${id} is only read through Claude`);
  // As the request will be sent: `..` and the like are gone before the path is judged, and the site cannot be another.
  const at = typeof path === 'string' && path.startsWith('/') ? new URL(`https://app.invalid${path}`) : null;
  if (!at || at.host !== 'app.invalid' || !(body === undefined ? t.gets : t.posts).some((r) => r.test(at.pathname))) throw new Error(`${id}: ${String(path).slice(0, 200)} is not a read that a plugin may make`);
  return await t.read(at.pathname + at.search, body, signal);
}

/** One read through Claude's own connection to the app: a locked-down run that may only use the app's read tools (signals/claudeJson.ts). */
export async function askApp(who: string, id: string, prompt: unknown, signal: AbortSignal): Promise<unknown> {
  const r = readerOf(id);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT) throw new Error('prompt is needed');
  const tools = r.tools();
  // Without tools the run could read nothing, and its answer would be made up.
  if (!tools.length || !r.connector) throw new Error(`${r.label}: no read tools are configured`);
  await requireConnector(r.connector);
  const look = lookingNow(id);
  const whole = `${r.lead?.() ?? ''}${prompt}`;
  // One that starts with a dash would be read as a flag.
  const got = await claudeJson<unknown>(whole.startsWith('-') ? `\n${whole}` : whole, tools, { model: r.model(), effort: r.effort, retries: 1, signal, timeoutMs: r.timeoutMs, onWait: look?.waiting, onStart: look?.started, who });
  if (!got.ok || !got.data || typeof got.data !== 'object') throw new Error(`${r.label}: ${got.error ?? 'no reply'}`);
  return got.data;
}
