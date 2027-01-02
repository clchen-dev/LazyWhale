import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionMessage } from '@ws/shared';
import { ME } from '../config.ts';
import { db } from '../db.ts';
import { maskSecrets } from '../secrets.ts';
import { logger } from './log.ts';

const log = logger('handover');

/*
 * What a new agent is told when it takes a task over from another one (docs/MODEL-ACCESS.md): what the task is, where it
 * stands, the cards that wait, the last turns word for word, and a file with the whole conversation. It goes in front of
 * the message that woke the task, inside a mark, so the page shows only the message.
 */

const OPEN = '<lazywhale-handover>', CLOSE = '</lazywhale-handover>';
/** `text` with what only the agent reads in front of it. A mark inside that part would end it early, so it is taken out. */
export const withBrief = (brief: string, text: string) => `${OPEN}\n${brief.replace(/<\/?lazywhale-handover>/g, '').trim()}\n${CLOSE}\n\n${text}`;
/** A message as it was written, without that part. Only the one at the very start counts: nobody else's text is cut. */
export const withoutBrief = (text: string) => {
  if (!text.trimStart().startsWith(OPEN)) return text;
  const end = text.indexOf(CLOSE);
  return end < 0 ? text : text.slice(end + CLOSE.length).trimStart();
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… (cut here; whole in the file)` : s);
const WHO: Partial<Record<SessionMessage['role'], string>> = { user: 'USER', assistant: 'AGENT' };

/** The last turns, newest kept: whole messages up to `max` characters. */
export function lastTurns(ms: SessionMessage[], max = 24_000): string {
  const out: string[] = [];
  let n = 0;
  for (const m of [...ms].reverse()) {
    const line = m.role === 'tool' ? `  [step] ${m.text.replace(/\s+/g, ' ').slice(0, 200)}` : WHO[m.role] ? `${WHO[m.role]}: ${clip(m.text, 6000)}` : '';
    if (!line) continue;
    if (n + line.length > max && out.length) break;
    n += line.length;
    out.unshift(line);
  }
  return out.join('\n');
}

const FOLDER = '.lazywhale', FILE = 'earlier-conversation.md';
/**
 * The whole conversation, in the task's folder: the one place every agent may read, a sandboxed one too. The folder ignores
 * itself, so git never sees it. Keys and tokens are blanked. Null when it cannot be written.
 */
export function keepRecord(cwd: string, ms: SessionMessage[]): string | null {
  try {
    const dir = join(cwd, FOLDER), ignore = join(dir, '.gitignore');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
    const text = ms.map((m) => (m.role === 'tool' ? `- step: ${m.text}` : `## ${WHO[m.role] ?? 'NOTE'} · ${m.at}\n\n${m.text}`)).join('\n\n');
    writeFileSync(join(dir, FILE), maskSecrets(text, '[hidden]').text, { mode: 0o600 });
    return `${FOLDER}/${FILE}`;
  } catch (e) { log.warn('the earlier conversation was not written out:', e); return null; }
}

interface Waiting { id: string; state: string; tool: string; summary: string; command: string | null; call_payload: string | null; payload: string }
/** The cards of the task that are still open: the new agent has to make these calls once they are approved. */
function cards(task: string): string {
  const acts = db.prepare("SELECT id, state, tool, summary, command, call_payload, payload FROM actions WHERE task = ? AND state IN ('pending', 'approved') ORDER BY n").all(task) as Waiting[];
  const asks = db.prepare("SELECT id, question FROM asks WHERE task = ? AND status = 'open' ORDER BY created_at").all(task) as { id: string; question: string }[];
  return [
    ...acts.map((a) => `- action ${a.id} (${a.state === 'pending' ? `waits for ${ME}` : 'approved, not done yet'}): ${a.summary}\n  Tool ${a.tool}. The call, to be made exactly like this once it is approved (not before):\n${clip(a.command ?? a.call_payload ?? a.payload, 8000)}`),
    ...asks.map((q) => `- question ${q.id} (waits for ${ME}'s answer): ${q.question}`),
  ].join('\n');
}

export interface Before { from: string; messages: SessionMessage[]; cwd: string; kickoff: string; summary: string | null; notes: string[] }
export function briefOf(task: string, b: Before): string {
  const file = keepRecord(b.cwd, b.messages), waiting = cards(task), turns = lastTurns(b.messages);
  const awake = (db.prepare('SELECT resident FROM tasks WHERE id = ?').get(task) as { resident: number } | undefined)?.resident;
  return [
    `LazyWhale: you take this task over from another agent (${b.from}). ${ME} changed which agent does the work; for them it is one conversation that simply goes on, so do not introduce yourself, do not say that you are new, and do not start over. The folder is as the other agent left it. Its tools may have had other names than yours; a tool you do not have: say what is missing.`,
    b.kickoff.trim() && `What the task was started with (its opening steps are done):\n${b.kickoff.trim()}`,
    b.summary?.trim() && `Where it stands:\n${b.summary.trim()}`,
    b.notes.length > 0 && `The latest milestones, oldest first:\n${b.notes.map((n) => `- ${n}`).join('\n')}`,
    waiting && `Cards on ${ME}'s page. They stay; do not propose them again:\n${waiting}`,
    turns && `The end of the conversation, word for word:\n${turns}`,
    file && `The whole conversation is in ${file} (in the task's folder, ignored by git). Look there when something above is not enough.`,
    `What the other agent ran in the background and every timer inside its own process (such as CronCreate) ended with it. Start again what the task still needs.${awake ? ` This task is kept awake because it does something at set times or watches something: look above for what and how often. For work at set times use LazyWhale's automations (cron_list first, then cron_create; ${ME} turns it on), for one later look follow_up. Say in your answer what you set up again, and what you could not.` : ''}`,
    'What follows is the next message of this conversation. Act on it.',
  ].filter(Boolean).join('\n\n');
}
