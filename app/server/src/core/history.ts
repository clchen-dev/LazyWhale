import { statSync } from 'node:fs';
import type { PastTalk, PastTalkPage, SessionMessage } from '@ws/shared';
import { db } from '../db.ts';
import { linesFrom, toMessages } from '../sessions.ts';
import { chatOfDay } from '../taskChat.ts';
import { keptFile } from './conversations.ts';
import { messagesOf } from './executors.ts';

/*
 * Settings → Conversations (docs/CONVERSATION-EXPORT.md): every conversation there is, to find and to read again. It
 * reads what is kept (core/conversations.ts, the table `dispatch`) and changes nothing.
 *
 * - A task is one line, also after its clean-up, with all its conversations in the order they were held (a /clear or a
 *   new session starts another). One without a task is a line of its own. The main chat is one line per day, in this
 *   Mac's time.
 * - Ids: the task's (M-5), the day (2026-12-31), or k<number> for a conversation without a task.
 * - A conversation can be hundreds of MB, nearly all of it tool output, so it is read from its end, a piece at a time.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MB = 1024 * 1024;
/** The most that is read for one answer; what comes before it is one more request. */
const MOST = 64 * MB;

interface Part { n: number; source: string; session: string | null }

const TALKS = `SELECT COALESCE(k.task, 'k' || k.n) AS id, k.task, COUNT(*) AS parts, SUM(k.bytes) AS bytes, MIN(k.first_at) AS firstAt, MAX(k.last_at) AS lastAt,
    COALESCE(NULLIF(t.title, ''), k.title) AS title, k.agent, t.id IS NOT NULL AS known
  FROM kept_conversations k LEFT JOIN tasks t ON t.id = k.task WHERE k.bytes > 0`;
type TalkRow = Omit<PastTalk, 'kind' | 'messages' | 'known'> & { known: number };
// With MAX() in the list SQLite takes the bare columns (title, agent) from the row that has it: the latest one.
const toTalk = (r: TalkRow): PastTalk => ({ ...r, kind: 'task', messages: null, known: !!r.known });
const DAYS = "SELECT date(at, 'localtime') AS id, COUNT(*) AS messages, MIN(at) AS firstAt, MAX(at) AS lastAt FROM dispatch WHERE pending = 0";
const toDay = (r: { id: string; messages: number; firstAt: string; lastAt: string }): PastTalk => ({ ...r, kind: 'main', task: null, title: '', agent: null, bytes: null, parts: 1, known: false });

/** All of them, the latest first. */
export function pastTalks(): PastTalk[] {
  const talks = (db.prepare(`${TALKS} GROUP BY 1`).all() as TalkRow[]).map(toTalk);
  const days = (db.prepare(`${DAYS} GROUP BY 1`).all() as Parameters<typeof toDay>[0][]).map(toDay);
  return [...talks, ...days].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

const isSaid = (m: SessionMessage) => m.role === 'user' || m.role === 'assistant';

/** What was said in one conversation before `end` (all of it when null), from its last `count` things on, and where that begins (0: at its start). */
async function before(p: Part, end: number | null, count: number, room: number): Promise<{ messages: SessionMessage[]; from: number; read: number }> {
  const id = String(p.n);
  let all: SessionMessage[] = [], left = count;
  /** Where to cut, once enough was said: the first index to keep. */
  const cut = () => { let i = all.length; left = count; while (i > 0 && left > 0) if (isSaid(all[--i]!)) left--; return i; };
  if (p.source.startsWith('session:')) {
    all = messagesOf(p.source.slice(8)).slice(0, end ?? undefined).map((m) => ({ ...m, sessionId: id }));
    const i = cut(), from = left ? 0 : i;
    return { messages: all.slice(from), from, read: 0 };
  }
  const file = keptFile(p);
  if (!file) return { messages: [], from: 0, read: 0 };
  const size = statSync(file).size;
  const start = Math.min(end ?? size, size);
  let to = start, read = 0;
  for (let span = 2 * MB; to > 0 && left > 0 && (read < room || to === start); span = Math.min(span * 2, MOST)) {
    const from = Math.max(0, to - span), got = linesFrom(file, from, to, true);
    read += to - from;
    // No whole line in it: one long line, which a wider look may hold. Longer than the most there is room for, it is passed over.
    if (!got.lines.length && from > 0 && span < MOST) continue;
    all = [...toMessages(id, got.lines, got.at), ...all];
    to = got.lines.length ? got.at : from;
    if (all.filter(isSaid).length >= count) left = 0;
    await new Promise((r) => { setImmediate(r); }); // the rest of LazyWhale gets its turn
  }
  let i = cut();
  if (left) return { messages: all, from: to, read };
  // A line can hold several messages: from its first one on. A message's number says where its line is (toMessages).
  const line = (m: SessionMessage) => Math.floor(m.seq / 64);
  while (i > 0 && line(all[i - 1]!) === line(all[i]!)) i--;
  return { messages: all.slice(i), from: line(all[i]!), read };
}

/** One conversation: its last `count` things said, or those before `cursor` (the `earlier` of the answer before). Null when there is none by that id. */
export async function pastTalk(id: string, cursor: string | null = null, count = 60, room = MOST): Promise<PastTalkPage | null> {
  if (DAY.test(id)) {
    const day = db.prepare(`${DAYS} AND date(at, 'localtime') = ? GROUP BY 1`).get(id) as Parameters<typeof toDay>[0] | undefined;
    return day ? { talk: toDay(day), entries: chatOfDay(id), messages: [], earlier: null } : null;
  }
  const talk = db.prepare(`${TALKS} AND COALESCE(k.task, 'k' || k.n) = ? GROUP BY 1`).get(id) as TalkRow | undefined;
  if (!talk) return null;
  const parts = db.prepare("SELECT n, source, session FROM kept_conversations WHERE bytes > 0 AND COALESCE(task, 'k' || n) = ? ORDER BY first_at, n").all(id) as Part[];
  const at = /^(\d+):(\d*)$/.exec(cursor ?? '');
  let i = at ? parts.findIndex((p) => p.n === Number(at[1])) : parts.length - 1;
  let end = at?.[2] ? Number(at[2]) : null, earlier: string | null = null, messages: SessionMessage[] = [], read = 0;
  for (; i >= 0; i--, end = null) {
    const said = messages.filter(isSaid).length;
    if (said >= count || read >= room) { earlier = `${parts[i]!.n}:`; break; }
    const got = await before(parts[i]!, end, count - said, room - read);
    messages = [...got.messages, ...messages];
    read += got.read;
    if (got.from > 0) { earlier = `${parts[i]!.n}:${got.from}`; break; }
  }
  return { talk: toTalk(talk), messages, earlier };
}
