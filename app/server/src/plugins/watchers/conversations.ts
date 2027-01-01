import type { Conversation, ConversationMessage, SignalSource } from '@ws/shared';
import { config, ME } from '../../config.ts';
import { db, now } from '../../db.ts';
import { changed } from '../../bus.ts';
import { claudeJson } from '../../signals/claudeJson.ts';

/*
 * Conversations: messages about one thing, kept together. A Slack thread (or a one-to-one DM channel), a Jira ticket,
 * a PR, a Confluence page is one conversation; each new message is added to it. What the page and a notification show
 * for it: the last three messages as written, and a short summary of the earlier ones.
 *
 * Every message counts once: a message is stored once by its id (signals table), and only a message stored for the
 * first time is added here. A new reply in a thread already on the page is a new message, so it is shown and notified
 * like the first one, with the conversation around it.
 */

export const KEEP = 3;
const EARLIER_MAX = 40;

interface Row { key: string; source: SignalSource; title: string; url: string | null; count: number; recent: string; earlier: string; summary: string | null; summary_count: number; first_at: string; last_at: string }

/** What groups a message with others: its thread or ticket; for a one-to-one Slack DM, the DM channel. */
export const conversationKey = (s: { id: string; sourceKey: string | null }) => /^slack:(D[A-Z0-9]+)\//.exec(s.id)?.[0].slice(0, -1) ?? s.sourceKey ?? s.id;

/** Adds a message to its conversation (made on the first message). Returns the conversation after the change. */
export function addMessage(s: { id: string; source: SignalSource; sourceKey: string | null; title: string; text: string; url: string | null; author: string | null; at: string }): Conversation {
  const key = conversationKey(s);
  const was = db.prepare('SELECT * FROM conversations WHERE key = ?').get(key) as Row | undefined;
  const msg: ConversationMessage = { id: s.id, author: s.author, text: s.text.slice(0, 1200), at: s.at, url: s.url };
  const recent = [...(was ? JSON.parse(was.recent) as ConversationMessage[] : []).filter((m) => m.id !== s.id), msg].sort((a, b) => a.at.localeCompare(b.at));
  const earlier = was ? JSON.parse(was.earlier) as string[] : [];
  while (recent.length > KEEP) {
    const m = recent.shift()!;
    earlier.push(`${m.author ?? '?'}: ${m.text.replace(/\s+/g, ' ').slice(0, 240)}`);
  }
  const count = (was?.count ?? 0) + 1;
  const last = recent[recent.length - 1]!;
  const t = now();
  db.prepare(`INSERT INTO conversations (key, source, title, url, count, recent, earlier, summary, summary_count, first_at, last_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET title = excluded.title, url = COALESCE(conversations.url, excluded.url), count = excluded.count, recent = excluded.recent,
      earlier = excluded.earlier, last_at = MAX(conversations.last_at, excluded.last_at), updated_at = excluded.updated_at`)
    .run(key, s.source, s.title, s.url, count, JSON.stringify(recent), JSON.stringify(earlier.slice(-EARLIER_MAX)), was?.first_at ?? s.at, last.at, t);
  return get(key)!;
}

export function get(key: string): Conversation | null {
  const r = db.prepare('SELECT * FROM conversations WHERE key = ?').get(key) as Row | undefined;
  return r ? view(r) : null;
}

/** The conversations of these keys, for the Messages tab. */
export function getMany(keys: string[]): Map<string, Conversation> {
  const out = new Map<string, Conversation>();
  for (const k of new Set(keys)) { const c = get(k); if (c) out.set(k, c); }
  return out;
}

function view(r: Row): Conversation {
  const earlier = JSON.parse(r.earlier) as string[];
  const recent = JSON.parse(r.recent) as ConversationMessage[];
  const older = r.count - recent.length;
  return { key: r.key, source: r.source, title: r.title, url: r.url, count: r.count, recent, earlier: older, summary: older > 0 ? (r.summary ?? fallbackSummary(earlier, older)) : null, firstAt: r.first_at, lastAt: r.last_at };
}

/** Without a written summary: who wrote the earlier messages and how it began. */
export function fallbackSummary(earlier: string[], older: number): string {
  const who = [...new Set(earlier.map((l) => l.split(':')[0]!.trim()).filter((w) => w && w !== '?'))].slice(0, 4);
  const first = earlier[0]?.split(': ').slice(1).join(': ').slice(0, 140) ?? '';
  return `${older} earlier ${older === 1 ? 'message' : 'messages'}${who.length ? ` from ${who.join(', ')}` : ''}${first ? `; it began: "${first}"` : ''}`;
}

let summarizing: Promise<void> | null = null;

/**
 * Writes a short summary for conversations whose earlier messages changed since their last summary (one small
 * Haiku call each, at most `max` per pass, one pass at a time). Runs after new messages are stored, never before a
 * notification: the notification uses what is there.
 */
export function summarizeDue(max = 3, write = writeSummary): Promise<void> {
  if (!config.signals.threadSummary) return Promise.resolve();
  if (summarizing) return summarizing;
  summarizing = (async () => {
    const since = new Date(Date.now() - 3 * 864e5).toISOString();
    const rows = db.prepare(`SELECT * FROM conversations WHERE count > ? AND summary_count < count - ? AND last_at > ? ORDER BY last_at DESC LIMIT ?`).all(KEEP, KEEP, since, max) as Row[];
    let wrote = 0;
    for (const r of rows) {
      const earlier = JSON.parse(r.earlier) as string[];
      const recent = JSON.parse(r.recent) as ConversationMessage[];
      const summary = await write(r.title, earlier, recent).catch(() => null);
      if (summary) wrote += db.prepare('UPDATE conversations SET summary = ?, summary_count = ? WHERE key = ? AND count = ?').run(summary.slice(0, 500), r.count - recent.length, r.key, r.count).changes;
    }
    // The summaries land after the messages were published: tell the page now, not at the next full rebuild.
    if (wrote) changed('signals');
  })().finally(() => { summarizing = null; });
  return summarizing;
}

async function writeSummary(title: string, earlier: string[], recent: ConversationMessage[]): Promise<string | null> {
  const r = await claudeJson<{ summary?: string }>(`Summarize the earlier part of this conversation for ${ME} in at most two short sentences: what it is about and where it stood before the latest messages. Plain English, no names of tools. Call ${ME} "you".
Conversation: ${title}
Earlier messages, oldest first:
${earlier.map((l) => `- ${l}`).join('\n')}
Latest messages (do not summarize these, they are shown as written):
${recent.map((m) => `- ${m.author ?? '?'}: ${m.text.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}
Reply with only {"summary": "…"}.`, [], { model: config.signals.slackModel, timeoutMs: 90_000 });
  return r.ok && typeof r.data?.summary === 'string' && r.data.summary.trim() ? r.data.summary.trim() : null;
}
