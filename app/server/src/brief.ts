import { ACTIONS, PR_CLASSES, classOf } from './core/actions.ts';
import { isPrClose } from './core/actionWhat.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ActionBrief } from '@ws/shared';
import { config, ME, ROLE } from './config.ts';
import { db } from './db.ts';
import { changed } from './bus.ts';
import { run } from './sh.ts';
import { L, lang } from './i18n.ts';
import { names, warmSlackNames } from './slackNames.ts';

const tongue = () => (lang() === 'zh' ? 'Chinese' : 'English');

/*
 * LazyWhale's remark on each action that waits for the user. The card itself is the session's (the situation, what approving
 * does, its claims: it has the task's whole context); LazyWhale adds a recommendation, where the action contradicts a note
 * from memory, and one hint when there is something neither the session's lines nor a mechanism covers.
 * One tool-less Sonnet call per action (about 5 s, a few cents).
 */

const cwd = join(config.dataDir, 'dispatch');
mkdirSync(cwd, { recursive: true });

const schema = () => ({
  type: 'object',
  properties: {
    hint: { type: 'string', description: `${tongue()}, at most two sentences, or an empty string (the usual case). Only something ${ME} should know before deciding that the session's own lines do not say: the text promises something in their name that another person has to do; a statement in the text has no claim or source behind it; it goes to the wrong audience or thread; it repeats what was already sent there. Never: a summary of the content, the order between cards (LazyWhale enforces it), that another card should be approved with this one, a request to note when something was checked, wording taste.` },
    recommend: { type: 'string', enum: ['approve', 'edit', 'reject'] },
    reason: { type: 'string', description: `${tongue()}, one short line: why that recommendation. For edit or reject it says what is wrong.` },
    conflicts: { type: 'array', maxItems: 4, description: `Only when notes from memory are given below: each place where this action contradicts one of them (it pushes to one release line where the note says three, it addresses someone the note says has left, it repeats what ${ME} rejected before). Empty when nothing contradicts.`, items: { type: 'object', properties: { note: { type: 'string', description: 'The name of the note, as given in [brackets].' }, text: { type: 'string', description: `${tongue()}, one line: what the action does and what the note says instead.` } }, required: ['note', 'text'] } },
  },
  required: ['hint', 'recommend', 'reason'],
});

interface Row { id: string; task: string | null; class: string; adapter: string | null; target: string | null; summary: string; payload: string; command: string | null; confidence: number | null; claims: string | null; why: string | null; background: string | null; does: string | null }

const busy = new Set<string>();

export async function briefAction(id: string) {
  if (busy.has(id)) return;
  busy.add(id);
  try {
    const a = db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Row | undefined;
    if (!a) return;
    // Slack ids become names in what the brief reads, so it writes "#support-acme", not "C0SUPPORT1".
    await warmSlackNames(a.target, a.summary, a.payload, a.why).catch(() => undefined);
    a.target = names(a.target); a.summary = names(a.summary); a.payload = names(a.payload); a.why = names(a.why);
    const t = a.task ? db.prepare('SELECT title, goal FROM tasks WHERE id = ?').get(a.task) as { title: string; goal: string } | undefined : undefined;
    const others = a.task ? [
      ...(db.prepare("SELECT id, summary, payload FROM actions WHERE task = ? AND state = 'pending' AND id != ?").all(a.task, a.id) as { id: string; summary: string; payload: string }[])
        .map((o) => `- action ${o.id}: ${o.summary}\n  ${o.payload.replace(/\s+/g, ' ').slice(0, 400)}`),
      ...(db.prepare("SELECT id, question, detail, options FROM asks WHERE task = ? AND status = 'open'").all(a.task) as { id: string; question: string; detail: string | null; options: string }[])
        .map((q) => `- question ${q.id}: ${q.question} ${q.detail ? `(${q.detail.replace(/\s+/g, ' ').slice(0, 300)})` : ''} options: ${(JSON.parse(q.options) as { label: string; description?: string }[]).map((o) => `${o.label}${o.description ? ` — ${o.description}` : ''}`).join(' / ')}`),
    ] : [];
    const mem = await import('./memory.ts');
    const fromMemory = mem.forBrief({ id: a.id, class: a.class, target: a.target, summary: a.summary, payload: a.payload, why: a.why }, t?.goal ?? '');
    const claims = a.claims ? (JSON.parse(a.claims) as { claim: string; source: string }[]).map((c) => `- ${c.claim} (${c.source})`).join('\n') : '';
    const prompt = `${ME} (${ROLE}) must approve or reject an outward action that an AI task session wants to take on their behalf. The session wrote the card's own lines (the situation, what approving does, the claims). You add one remark at its foot, and only when there is something they should know that the card does not already say; most cards need none. Recommend edit or reject only when the content itself is wrong or contradicts a note: never because another card has to go out first (LazyWhale holds the order). ${lang() === 'zh' ? 'Plain Chinese with Chinese punctuation (，。：)' : 'Plain English'}, short, no filler; keep code identifiers, PR numbers and ticket keys as they are.

Task: ${a.task ?? '-'} ${t ? `${t.title}\nTask goal: ${t.goal.slice(0, 1500)}` : ''}
Action class: ${a.class}${a.adapter ? ` via ${a.adapter}` : ''} (${isPrClose(a) ? 'closes the pull request; the text after --comment, if any, is posted as its closing comment. The content below is the command itself' : ACTIONS[classOf(a.class)].label})
Target: ${a.target ?? '-'}
Session's one-line summary: ${a.summary}
${a.command ? `Command: ${a.command.slice(0, 1500)}\n` : ''}Session's reason: ${a.why ?? '-'}
Session's lines on the card: ${a.background ?? '-'} / ${a.does ?? '-'}
Session's confidence: ${a.confidence ?? 'not given'}
Claims it rests on:
${claims || '-'}

What will be sent:
<<<
${a.payload.slice(0, 12000)}
>>>

Other cards from the same task waiting on ${ME} right now:
${others.join('\n') || '- none'}
${fromMemory.text ? `${fromMemory.text}\nA contradiction with a note ${ME} confirmed is a reason to recommend edit or reject, and goes in "conflicts". A note a session wrote and nobody confirmed is weaker: mention the contradiction, and say in the reason that the note is unconfirmed.` : ''}`;
    const r = await run(config.claude, ['-p', '--model', config.judgeModel, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
      '--json-schema', JSON.stringify(schema()), prompt], { cwd, timeoutMs: 180_000 });
    const out = JSON.parse(r.stdout) as { structured_output?: ActionBrief & { conflicts?: { note: string; text: string }[] } };
    if (!out.structured_output) return;
    const { conflicts, ...brief } = out.structured_output;
    const full: ActionBrief = fromMemory.notes.length ? { ...brief, ...mem.briefUsed(id, fromMemory.notes, conflicts ?? []) } : brief;
    db.prepare('UPDATE actions SET brief = ? WHERE id = ?').run(JSON.stringify(full), id);
    changed('actions');
    if (a.task && PR_CLASSES.includes(classOf(a.class))) void import('./reviewDigest.ts').then((m) => m.scheduleDigest(a.task!));
  } catch (e) {
    console.warn(`brief for ${id} failed`, e);
  } finally { busy.delete(id); }
}

/** Pending actions with no brief yet (after a restart, or from before briefs existed). */
export async function briefPending() {
  // Names for the Slack ids on cards already waiting (the page names them when it shows them).
  for (const r of db.prepare("SELECT target, summary, payload, brief FROM actions WHERE state = 'pending'").all() as { target: string | null; summary: string; payload: string; brief: string | null }[])
    await warmSlackNames(r.target, r.summary, r.payload, r.brief).catch(() => undefined);
  for (const r of db.prepare("SELECT id FROM actions WHERE state = 'pending' AND brief IS NULL").all() as { id: string }[]) await briefAction(r.id);
}
