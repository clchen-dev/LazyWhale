import { config } from '../../config.ts';
import { db } from '../../db.ts';
import { run } from '../../sh.ts';
import { claudeJson } from '../../signals/claudeJson.ts';
import { clip } from '../../core/clip.ts';
import { adfText, api } from '../../signals/jira.ts';

/*
 * What surrounds a new message, read before the dispatcher decides where it goes: a short "okay" or "updated, pls
 * check" means nothing on its own. Per signal: earlier messages LazyWhale saw in the same thread or DM and where they
 * went (from its own table, free), the Jira tickets it names (REST), its PR (gh), and for Slack the thread or the
 * messages just before it (one Haiku run for the whole batch). Every part is best effort: a source that fails or
 * times out is left out and the decision is made on the rest.
 */

export interface Ctx { id: string; source: string; title: string; text: string; url: string | null; source_key: string | null; at: string }

const TICKET = /\b([A-Z][A-Z0-9]+-\d+)\b/g;
const cut = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** Earlier signals in the same Slack channel or on the same ticket / thread, oldest first, with where each went. */
function earlier(s: Ctx): string[] {
  const channel = /^slack:([A-Z0-9]+)\//.exec(s.id)?.[1];
  const rows = db.prepare(`SELECT title, text, state, task, why, at FROM signals WHERE id != ? AND at < ? AND (source_key = ? OR (? IS NOT NULL AND id LIKE ?)) ORDER BY at DESC LIMIT 5`)
    .all(s.id, s.at, s.source_key, channel ?? null, `slack:${channel}/%`) as { title: string; text: string; state: string; task: string | null; why: string | null; at: string }[];
  return rows.reverse().map((r) => `  earlier (${r.at.slice(5, 16).replace('T', ' ')}): ${clip(`${r.title}: ${r.text}`, 220)} → ${r.task ? `task ${r.task}` : r.state === 'handled' ? `${config.me.name || 'he'} answered it himself` : r.state === 'seen' ? 'read, nothing done' : r.state}`);
}

const jiraSeen = new Map<string, { at: number; line: string }>();
async function ticket(key: string): Promise<string | null> {
  const hit = jiraSeen.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.line;
  try {
    const i = await api<{ fields: Record<string, unknown> }>(`/rest/api/3/issue/${key}?fields=summary,status,priority,assignee,issuetype,comment`);
    const f = i.fields;
    const nm = (v: unknown) => (v as { name?: string; displayName?: string } | null)?.name ?? (v as { displayName?: string } | null)?.displayName ?? '?';
    const comments = ((f.comment as { comments?: { author?: unknown; body?: unknown }[] } | null)?.comments ?? []).slice(-3)
      .map((c) => `    comment by ${nm(c.author)}: ${cut(adfText(c.body), 240)}`);
    const line = [`  ticket ${key} [${nm(f.issuetype)}, ${nm(f.priority)}, ${nm(f.status)}, assignee ${nm(f.assignee)}]: ${cut(String(f.summary ?? ''), 160)}`, ...comments].join('\n');
    jiraSeen.set(key, { at: Date.now(), line });
    return line;
  } catch { return null; }
}

async function pr(url: string): Promise<string | null> {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  if (!m) return null;
  const r = await run('gh', ['pr', 'view', m[2], '-R', m[1], '--json', 'title,state,isDraft,author,reviewDecision,additions,deletions,baseRefName'], { timeoutMs: 20_000 });
  if (r.code !== 0) return null;
  try {
    const p = JSON.parse(r.stdout) as { title: string; state: string; isDraft: boolean; author: { login: string }; reviewDecision: string | null; additions: number; deletions: number; baseRefName: string };
    return `  PR ${m[1].split('/')[1]}#${m[2]} [${p.isDraft ? 'DRAFT' : p.state}${p.reviewDecision ? `, ${p.reviewDecision}` : ''}, → ${p.baseRefName}, +${p.additions}/-${p.deletions}] by ${p.author.login}: ${cut(p.title, 160)}`;
  } catch { return null; }
}

const SLACK_TOOLS = ['mcp__claude_ai_Slack__slack_read_thread', 'mcp__claude_ai_Slack__slack_read_channel'];
/**
 * The Slack read is best effort and routing waits on it: at most a minute once it runs (a model slot wait not
 * counted), with less thinking. Past that the dispatcher decides on the rest of the context.
 */
export const SLACK_AROUND_RUN = { timeoutMs: 60_000, effort: 'low' } as const;

/** The thread a Slack message is in, or the few messages before it. One Haiku run for up to six messages. */
async function slackAround(items: Ctx[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = items.flatMap((s) => {
    const m = /^slack:([A-Z0-9]+)\/([\d.]+)$/.exec(s.id);
    const thread = /^slack:[A-Z0-9]+\/([\d.]+)$/.exec(s.source_key ?? '')?.[1];
    return m ? [{ id: s.id, channel: m[1], ts: m[2], thread: thread && thread !== m[2] ? thread : null }] : [];
  }).slice(0, 6);
  if (!list.length) return out;
  const prompt = `The Slack connector may take a few seconds to connect; if its tools aren't listed yet, load them with ToolSearch and try again.
For each Slack message below, read what surrounds it so someone can tell what it is about:
- it has a thread: read that thread (slack_read_thread, channel_id and the thread's message_ts) and keep the messages before it, at most 8, oldest first;
- no thread: read the channel (slack_read_channel) around it and keep the 6 messages just before it, oldest first.
Messages:
${list.map((x) => `- id ${x.id} | channel_id ${x.channel} | message ts ${x.ts} | ${x.thread ? `thread ts ${x.thread}` : 'no thread'}`).join('\n')}
Reply with ONLY a JSON array, no prose: [{"id":"the id above","lines":["display name: what they wrote, max 240 chars", ...]}]. An id you could not read gets "lines": [].`;
  // Dispatch waits for this, and it is only extra reading: a run takes a few seconds, or hangs on the connector until
  // its limit (10 of the last 30 on 11-26, 5 minutes each, the messages shown as "dispatching" meanwhile). One minute,
  // then the messages are dispatched without it.
  const r = await claudeJson<{ id: string; lines: string[] }[]>(prompt, SLACK_TOOLS, { model: config.signals.slackModel, ...SLACK_AROUND_RUN });
  if (!r.ok || !Array.isArray(r.data)) return out;
  for (const x of r.data) {
    const lines = (Array.isArray(x?.lines) ? x.lines : []).filter((l) => typeof l === 'string').slice(-8);
    if (lines.length) out.set(x.id, lines.map((l) => `  before it in Slack: ${cut(l, 260)}`).join('\n'));
  }
  return out;
}

/** Context per signal id, as indented lines for the dispatcher's prompt. Empty when nothing was found. */
export async function contextFor(items: Ctx[]): Promise<Map<string, string>> {
  const slack = config.signals.context ? slackAround(items.filter((s) => s.source === 'slack')).catch(() => new Map<string, string>()) : Promise.resolve(new Map<string, string>());
  const parts = await Promise.all(items.map(async (s) => {
    const keys = [...new Set([...`${s.source_key ?? ''} ${s.title} ${s.text}`.matchAll(TICKET)].map((m) => m[1]))].filter((k) => !/^(UTF|ISO|SHA|AES|RFC|HTTP|TLS)-/.test(k)).slice(0, 2);
    const [tickets, pull] = config.signals.context
      ? await Promise.all([Promise.all(keys.map(ticket)), s.url ? pr(s.url) : null])
      : [[], null];
    return [s.id, [...earlier(s), ...tickets.filter(Boolean), pull].filter(Boolean) as string[]] as const;
  }));
  const around = await slack;
  return new Map(parts.map(([id, lines]) => [id, [...lines, around.get(id)].filter(Boolean).join('\n')]));
}
