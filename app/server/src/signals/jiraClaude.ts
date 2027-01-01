import { config, ME } from '../config.ts';
import { claudeJson } from './claudeJson.ts';
import type { LlmPriority } from '../core/llmSlots.ts';

/*
 * Jira and Confluence through Claude Code's own Atlassian connector, for an install with no Jira API token
 * (signals.jiraVia 'auto' without a token, or 'claude'). Each read is one short headless Claude turn (the user's own
 * Claude Code login, `claudeJson`) that may use only the read-only search and get tools in signals.jiraTools, and
 * replies with JSON. Nothing is stored on this Mac: the connector holds the login.
 *
 * Slower and not free like the REST token (a call takes 10-20 s), so: signals poll at most every
 * signals.jiraClaudeEveryMin (10), ticket facts are read in one batch per set of keys and kept 10 minutes, and the
 * voice dictionary reads a sample instead of every ticket.
 */

const cloud = () => config.signals.jiraSite;
const run = <T>(prompt: string, timeoutMs = 240_000, signal?: AbortSignal, llm?: LlmPriority) => claudeJson<T>(
  `The Atlassian connector may take a few seconds to connect; if its tools aren't listed yet, load them with ToolSearch and try again. Use whichever Atlassian connector is available, with cloudId "${cloud()}". Read only: never create, edit, comment or transition anything.\n\n${prompt}`,
  config.signals.jiraTools, { model: config.signals.jiraModel, retries: 1, timeoutMs, signal, llm },
);
const fail = (what: string, e: string | null) => new Error(`Jira through Claude Code's Atlassian connector: ${what} failed: ${e ?? 'no reply'}`);

/** What LazyWhale reads about a ticket. `text` and `myLastCommentAt` only when asked for. */
export interface IssueFacts {
  key: string; summary: string; status: string | null; statusCategory: string | null; priority: string | null;
  assignee: string | null; type: string | null; text?: string; myLastCommentAt?: string | null;
}

const cache = new Map<string, { at: number; withText: boolean; withComments: boolean; facts: IssueFacts | null }>();
const FRESH = 10 * 60_000;

/** Facts about tickets, in one call for all keys not read in the last 10 minutes. A key Jira does not know is null. */
export async function issues(keys: string[], opts: { text?: boolean; myComments?: boolean; llm?: LlmPriority } = {}): Promise<Map<string, IssueFacts | null>> {
  const want = [...new Set(keys)].filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k)).slice(0, 40);
  const out = new Map<string, IssueFacts | null>();
  const todo: string[] = [];
  for (const k of want) {
    const c = cache.get(k);
    if (c && Date.now() - c.at < FRESH && (!opts.text || c.withText) && (!opts.myComments || c.withComments)) out.set(k, c.facts);
    else todo.push(k);
  }
  if (!todo.length) return out;
  const r = await run<{ issues?: IssueFacts[] }>(`Read these Jira tickets: ${todo.join(', ')} (one search with JQL "key in (${todo.join(', ')})" is enough; fields summary, status, priority, assignee, issuetype${opts.text ? ', description' : ''}${opts.myComments ? ', comment' : ''}).
Reply with only this JSON:
{"issues": [{"key": "…", "summary": "…", "status": "status name", "statusCategory": "new | indeterminate | done", "priority": "priority name", "assignee": "display name or null", "type": "issue type"${opts.text ? ', "text": "the description as plain text, at most 4000 characters"' : ''}${opts.myComments ? `, "myLastCommentAt": "ISO time of the newest comment by accountId ${config.me.jiraAccountId || 'the current user'}, or null"` : ''}}]}
Leave out a key Jira does not find. Copy names and times exactly.`, undefined, undefined, opts.llm);
  if (!r.ok || !r.data) throw fail(`reading ${todo.join(', ')}`, r.error);
  const got = new Map((Array.isArray(r.data.issues) ? r.data.issues : []).filter((i) => typeof i?.key === 'string').map((i) => [i.key, i] as const));
  for (const k of todo) {
    const facts = got.get(k) ?? null;
    cache.set(k, { at: Date.now(), withText: !!opts.text, withComments: !!opts.myComments, facts });
    out.set(k, facts);
  }
  return out;
}

/** A sample of the user's tickets and pages for the voice dictionary: summaries, labels, components, people, titles. */
export async function vocabularySample(days: number): Promise<{ projects: string[]; issues: { summary: string; labels: string[]; components: string[]; people: string[] }[]; pages: { title: string; space: string | null }[] }> {
  const r = await run<{ projects?: string[]; issues?: { summary: string; labels?: string[]; components?: string[]; people?: string[] }[]; pages?: { title: string; space?: string | null }[] }>(`For a speech recognizer's vocabulary, collect ${ME}'s work words from the last ${days} days:
1. Jira: JQL "(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= -${days}d ORDER BY updated DESC", up to 200 tickets (page through results), fields summary, labels, components, project, assignee, reporter.
2. Confluence: CQL "type = page AND contributor = currentUser() AND lastmodified >= now(\\"-${days}d\\")", up to 200 pages: title and space key.
Reply with only this JSON:
{"projects": ["project keys, most used first"], "issues": [{"summary": "…", "labels": [], "components": [], "people": ["assignee and reporter display names"]}], "pages": [{"title": "…", "space": "space key"}]}`, 600_000);
  if (!r.ok || !r.data) throw fail('the vocabulary sample', r.error);
  return {
    projects: Array.isArray(r.data.projects) ? r.data.projects.filter((p) => typeof p === 'string') : [],
    issues: (Array.isArray(r.data.issues) ? r.data.issues : []).map((i) => ({ summary: String(i?.summary ?? ''), labels: i?.labels ?? [], components: i?.components ?? [], people: i?.people ?? [] })),
    pages: (Array.isArray(r.data.pages) ? r.data.pages : []).map((p) => ({ title: String(p?.title ?? ''), space: p?.space ?? null })),
  };
}

/** For a test: forget what was read. */
export const _forget = () => cache.clear();
