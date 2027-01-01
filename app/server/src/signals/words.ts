import type { WorkText } from '@lazywhale/plugin-sdk';
import { config, ME, ROLE } from '../config.ts';

/*
 * The words of the user's work, for a plugin that may read them (ctx.work; the voice dictionary is built from them):
 * their Jira tickets and Confluence pages of the last year (REST, read only) and the team's own words in Slack (one
 * Claude run with the Slack connector that may only search). The sign-ins stay here; the plugin gets the texts.
 */

const SINCE_DAYS = 365;

/*
 * Without a Jira token (signals.jiraVia 'auto' or 'claude'), Jira and Confluence come from one sample through Claude
 * Code's Atlassian connector: about 200 of your tickets and 200 of your pages, not every ticket of your projects.
 */
let sample: { at: number; p: ReturnType<typeof import('./jiraClaude.ts')['vocabularySample']> } | null = null;
const viaConnector = async () => (await import('./jira.ts')).via().then((v) => v === 'claude');
function connectorSample() {
  if (!sample || Date.now() - sample.at > 3600_000) sample = { at: Date.now(), p: import('./jiraClaude.ts').then((j) => j.vocabularySample(SINCE_DAYS)) };
  return sample.p;
}

export async function jiraTexts(): Promise<WorkText[]> {
  if (await viaConnector()) {
    const s = await connectorSample();
    const out: WorkText[] = s.projects.map((p) => ({ text: p }));
    for (const i of s.issues) {
      out.push({ text: [i.summary, ...i.labels, ...i.components].join(' \n ') });
      for (const p of i.people) if (p) out.push({ text: p, person: true });
    }
    return out;
  }
  const { api } = await import('./jira.ts');
  interface Issue { fields: { summary?: string; labels?: string[]; components?: { name: string }[]; project?: { key: string }; assignee?: { displayName?: string } | null; reporter?: { displayName?: string } | null } }
  const search = async (jql: string, fields: string[], cap: number) => {
    const out: Issue[] = [];
    let next: string | undefined;
    do {
      const r = await api<{ issues?: Issue[]; nextPageToken?: string }>('/rest/api/3/search/jql', { jql, fields, maxResults: 100, ...(next ? { nextPageToken: next } : {}) });
      out.push(...(r.issues ?? []));
      next = r.nextPageToken;
    } while (next && out.length < cap);
    return out;
  };
  // The projects you worked in this year, then their tickets.
  const mine = await search(`(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= -${SINCE_DAYS}d`, ['project'], 2000);
  const counts = new Map<string, number>();
  for (const i of mine) { const k = i.fields.project?.key; if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
  const projects = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k]) => k);
  if (!projects.length) return [];
  const issues = await search(`project in (${projects.map((p) => `"${p}"`).join(',')}) AND updated >= -${SINCE_DAYS}d ORDER BY updated DESC`, ['summary', 'labels', 'components', 'assignee', 'reporter'], 12_000);
  const out: WorkText[] = projects.map((p) => ({ text: p }));
  for (const i of issues) {
    const f = i.fields;
    out.push({ text: [f.summary ?? '', ...(f.labels ?? []), ...(f.components ?? []).map((c) => c.name)].join(' \n ') });
    for (const p of [f.assignee?.displayName, f.reporter?.displayName]) if (p) out.push({ text: p, person: true });
  }
  return out;
}

export async function confluenceTexts(): Promise<WorkText[]> {
  if (await viaConnector()) return (await connectorSample()).pages.map((p) => ({ text: `${p.title} \n ${p.space ?? ''}` }));
  const { api } = await import('./jira.ts');
  interface Hit { content?: { title?: string; space?: { key?: string } }; title?: string; resultGlobalContainer?: { title?: string } }
  const search = async (cql: string, cap: number) => {
    const out: Hit[] = [];
    let path: string | null = `/wiki/rest/api/search?limit=100&expand=content.space&cql=${encodeURIComponent(cql)}`;
    while (path && out.length < cap) {
      const r: { results?: Hit[]; _links?: { next?: string } } = await api(path);
      out.push(...(r.results ?? []));
      const n = r._links?.next;
      path = n ? (n.startsWith('/wiki') ? n : `/wiki${n}`) : null;
    }
    return out;
  };
  // The spaces you wrote in this year, then the titles of their pages.
  const mine = await search(`type = page AND contributor = currentUser() AND lastmodified >= now("-${SINCE_DAYS}d")`, 1000);
  const spaces = [...new Set(mine.map((h) => h.content?.space?.key).filter(Boolean) as string[])].slice(0, 15);
  if (!spaces.length) return mine.map((h) => ({ text: h.content?.title ?? h.title ?? '' }));
  const pages = await search(`type = page AND space in (${spaces.map((s) => `"${s}"`).join(',')}) AND lastmodified >= now("-${SINCE_DAYS}d")`, 6000);
  return [...mine, ...pages].map((h) => ({ text: `${h.content?.title ?? h.title ?? ''} \n ${h.resultGlobalContainer?.title ?? ''}` }));
}

const SLACK_TOOLS = ['mcp__claude_ai_Slack__slack_search_public_and_private'];

export async function slackTerms(signal?: AbortSignal): Promise<{ term: string; count: number; zh?: string | null }[]> {
  const { claudeJson } = await import('./claudeJson.ts');
  const months = 6;
  const since = new Date(Date.now() - months * 30 * 864e5).toISOString().slice(0, 10);
  const r = await claudeJson<{ terms?: { term: string; count: number; zh?: string | null }[] }>(`The Slack connector may take a few seconds to connect; if its search tool isn't listed yet, load it with ToolSearch and try again.
You are collecting the vocabulary of the team of ${ME} (${ROLE}) from Slack, for a speech recognizer. Read only: never post or react.
Use the Slack search tool (public and private) about 25 times, limit 20, include_context false, channel messages only (not one-to-one or group DMs). Spread the searches over ${months} months (filters "after:${since}" and month windows such as "after:2026-06-01 before:2026-07-01"), and vary the keywords across the team's work: release, deploy, tenant, rule, feature, oncall, alert, PR, Jira, test, cluster, client.
From the messages you read, list the team's own words that a general speech recognizer would likely get wrong or misspell: product, service, repo and tool names, infrastructure, internal concepts and jargon (English or Chinese), customer or tenant names, ticket prefixes, acronyms, and colleagues' names. Not ordinary words. For each, about how many times you saw it, and the Chinese word colleagues use for it when they use one.
Reply with JSON only: {"terms":[{"term":"ClickHouse","count":12,"zh":null},{"term":"tenant","count":30,"zh":"租户"}]}`, SLACK_TOOLS, { model: config.dispatchModel, retries: 1, timeoutMs: 15 * 60_000, signal });
  if (!r.ok) throw new Error(r.error ?? 'the Slack run failed');
  return (r.data?.terms ?? []).filter((t) => t && typeof t.term === 'string');
}
