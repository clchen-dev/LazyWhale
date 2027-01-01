import { mkdirSync } from 'node:fs';
import { clip } from '../../core/clip.ts';
import { join } from 'node:path';
import type { DispatchEntry, Signal } from '@ws/shared';
import { config, ME, ROLE } from '../../config.ts';
import { db, now } from '../../db.ts';
import { changed } from '../../bus.ts';
import { run } from '../../sh.ts';
import { claudeJson, imagesIn, keepImages } from '../../uploads.ts';
import { PICKABLE } from '../../templates.ts';
import { createTask, dropTask, getTask, listTasks, nameTask, sendToTask, setPinned, setTitle, taskEvent, titleSource } from '../../tasks.ts';
import { addChat, dropRelay, finishChat, focusContext, listAllChat, listTaskChat, setRelay, tagChat } from '../../taskChat.ts';
import { L, lang } from '../../i18n.ts';
import { llmHeld } from '../../core/llmLog.ts';
import { people as peopleNotes } from '../../memory.ts';

const zh = () => lang() === 'zh';

/*
 * LazyWhale itself: the one assistant you talk to, on the LazyWhale page and on every task page. It does no work itself. Each
 * message is one tool-less `claude -p` call (config.chatModel) that sees the whole board and, on a task page, that task
 * in detail, and decides: a new task, a message for a task's session, a close, a pin, or a direct answer. Work always
 * happens in a task's own session; its reply comes back to where you typed (taskChat.ts holds the shared log).
 */

const cwd = join(config.dataDir, 'dispatch');
mkdirSync(cwd, { recursive: true });

export const listDispatch = (): DispatchEntry[] => listAllChat();

// The board title is what ${ME} scans to find a task: it says what the work is, not which ticket it came from.
const titleRule = () => `one line in ${zh() ? 'Chinese' : 'English'} (product, repo and people names stay as they are), at most ${zh() ? 30 : 60} characters, that says what the work is about so it can be told apart from other tasks at a glance. Lead with the subject and the problem or the thing to do. Leave out ticket keys, PR numbers and alert names: the board shows those as labels next to the title.`;

/** The most tasks one message opens. */
const MAX_NEW = 8;

const schema = () => ({
  type: 'object',
  properties: {
    intent: { type: 'string', enum: ['new', 'route', 'close', 'pin', 'answer'] },
    reply: { type: 'string', description: `What you say back to ${ME} as LazyWhale, their assistant: ${zh() ? 'first person (我), Chinese' : 'first person (I), English'}, one or two short sentences, warm but no filler.` },
    task: { type: 'string', description: 'route/close/pin: the existing task id, e.g. M-3. The page shows M-3 to them as 任务 3 / Task-3, so that is what they call it. On a task page it is that task unless they clearly mean another one.' },
    unpin: { type: 'boolean', description: 'pin: true when they ask to unpin it.' },
    message: { type: 'string', description: `route: the message for that task's Claude session, in English, in ${ME}'s voice and with every detail they gave.` },
    title: { type: 'string', description: `new: the board title: ${titleRule()}` },
    goal: { type: 'string', description: `new: the full instruction for the task session, keeping every detail ${ME} gave. Made on a task page: also carry over what that task already knows that the new one needs (alerts, links, findings, people), and say which task it came from.` },
    template: { type: 'string', enum: PICKABLE().map((t) => t.id) },
    priority: { type: 'string', enum: ['now', 'today', 'week'] },
    sourceUrl: { type: 'string', description: 'new: the PR / Jira / Slack / Confluence link the task is about, if any.' },
    later: { type: 'boolean', description: `new: true only when ${ME} says not to start it now (later, tomorrow, just note it down). It then waits as a suggestion.` },
    more: {
      type: 'array', maxItems: MAX_NEW - 1,
      description: `new: the further tasks, when the message asks for several separate pieces of work (see "Several tasks"). The fields above describe the first one; each item here is one more, complete on its own.`,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The board title of this task, by the same rule.' },
          goal: { type: 'string', description: `The full instruction for this task's session: what ${ME} asked for, applied to this one item only, with its own link. It does not mention the other items.` },
          template: { type: 'string', enum: PICKABLE().map((t) => t.id) },
          priority: { type: 'string', enum: ['now', 'today', 'week'] },
          sourceUrl: { type: 'string', description: 'The PR / Jira / Slack / Confluence link this task is about.' },
        },
        required: ['title', 'goal'],
      },
    },
  },
  required: ['intent', 'reply'],
});

interface NewTask { title?: string; goal?: string; template?: string; priority?: 'now' | 'today' | 'week'; sourceUrl?: string }
interface Decision extends NewTask { intent: 'new' | 'route' | 'close' | 'pin' | 'answer'; reply: string; later?: boolean; unpin?: boolean; task?: string; message?: string; more?: NewTask[] }

/**
 * The tasks one "new" decision opens. One message can ask for several separate pieces of work ("create tasks for
 * these four tickets"): then each gets its own task, with its own goal and its own source key, so one that already
 * has a task is passed to that task instead of opened twice. With one task the whole message is searched for a PR
 * link as before; with several, only the item's own link names what it is about.
 */
export function newTasks(d: NewTask & { more?: NewTask[] }, text: string): { title: string; goal: string; template?: string; priority?: 'now' | 'today' | 'week'; sourceUrl: string | null; sourceKey: string | null }[] {
  const more = (d.more ?? []).filter((m) => m && (m.goal?.trim() || m.title?.trim())).slice(0, MAX_NEW - 1);
  if (!more.length) return [{ title: d.title?.trim() || text.slice(0, 60), goal: d.goal?.trim() || text, template: d.template, priority: d.priority, sourceUrl: d.sourceUrl || null, sourceKey: sourceKeyOf(d.sourceUrl, text) }];
  const seen = new Set<string>();
  return [d, ...more].map((m) => ({
    title: m.title?.trim() || (m.goal ?? '').trim().slice(0, 60), goal: m.goal?.trim() || m.title!.trim(), template: m.template ?? d.template, priority: m.priority ?? d.priority,
    sourceUrl: m.sourceUrl || null, sourceKey: sourceKeyOf(m.sourceUrl),
  })).filter((m) => { if (!m.sourceKey) return true; if (seen.has(m.sourceKey)) return false; seen.add(m.sourceKey); return true; });
}

export { sourceKeyOf } from '../../sourceKey.ts';
import { sourceKeyOf } from '../../sourceKey.ts';

async function prompt(text: string, focus: string | null, images = 0) {
  const tasks = listTasks().filter((t) => t.state !== 'archived').slice(0, 40);
  const board = tasks.map((t) => `${t.id} [${t.state}] (${t.template}) ${t.title}${t.sourceUrl ? ` <${t.sourceUrl}>` : ''}${withWho(t)}${t.next ? ` — next (${t.next.owner}): ${t.next.text}` : ''}${t.summary ? ` — summary: ${t.summary.slice(0, 160)}` : ''}`).join('\n') || '(no tasks)';
  const line = (d: DispatchEntry) => `${d.role === 'you' ? ME : 'LazyWhale'}${d.scope ? ` (on ${d.scope}'s page)` : ''}: ${d.text.slice(0, 400)}`;
  const recent = listAllChat(8).map(line).join('\n');
  const here = focus ? listTaskChat(focus, 10).filter((d) => !listAllChat(8).some((x) => x.id === d.id)).map(line).join('\n') : '';
  return `You are LazyWhale, ${ME}'s assistant (${ME} is ${ROLE}). You look after all of ${ME}'s tasks. You never do work yourself; each task has its own Claude Code session that does the work. You decide what to do with ${ME}'s message.
${focus ? `\n${ME} is on the page of task ${focus}, so "this", "it" and "here" mean ${focus}. They can still ask about anything on the board or ask for new work.\n` : ''}
Intents:
- new: a new piece of work. Pick the template, write a title and a goal that keeps every detail they gave (links, names, constraints). If the same PR/ticket already has a live task on the board, use route instead.
  Several tasks: when the message names several separate things (several tickets, several PRs of different tickets, unrelated requests) and asks for a task each, or asks for work that is done per item, open one task per item: the first in title/goal/template/sourceUrl, the others in more. When they ask for one look across the items (compare them, one summary, one report), or the items are parts of one piece of work (the PRs of one ticket, a fix and its ports), it is one task. When it is unclear, one task per item they named is the safer reading: two things in one task cannot be followed, closed or handed over apart.
  Something they want done on a schedule (every weekday at 8, each Monday) is new work as well: its goal says to set it up as a LazyWhale automation with cron_create (a draft and a dry run that they check and turn on), not to do it now and not to keep a session awake for it.
- route: an instruction for an existing task (change what it does, look something up, redo, hold off), or a question only its session can answer. Pass it on as message. A forwarded message from someone a live task already handles (same person, a follow-up like "updated, pls review again") continues that task.
- close: they say a task is done or not needed.
- pin: they ask to pin a task (keep it, keep an eye on it, don't clean it up) or to unpin it.
- answer: a question you can answer from what is below (what is running, what waits on them, how a task is going, what a card means, what a session said). Anything that needs research, code, Jira, Slack or GitHub is new work or a route, not an answer.

Templates:
${PICKABLE().map((t) => `- ${t.id}: ${t.label} — ${t.description}`).join('\n')}

Board (live and recent tasks):
${board}
${focus ? `\nThe task ${ME} is looking at:\n${await focusContext(focus)}\n` : ''}
Recent chat with you:
${recent || '- none'}${here ? `\nEarlier on ${focus}'s page:\n${here}` : ''}

${ME}'s new message:
${text}${images ? `

The message has ${images} image${images === 1 ? '' : 's'} ${ME} pasted (the [Image: …] lines); you see ${images === 1 ? 'it' : 'them'} below. A task session cannot see them unless the line reaches it: when you pass the message on (route message, new goal), keep every [Image: …] line exactly as written.` : ''}`;
}

export async function decide(text: string, focus: string | null): Promise<Decision> {
  // Images pasted into the box (uploads.ts) go in with the prompt, so LazyWhale sees them as well as the session.
  const images = imagesIn(text);
  const { r, out } = await claudeJson(['--model', config.chatModel, '--tools', '', '--strict-mcp-config', '--no-session-persistence',
    '--json-schema', JSON.stringify(schema())], await prompt(text, focus, images.length), images, { cwd, timeoutMs: 180_000, llm: 'user' });
  // The login ran out or the usage limit is reached: sh.ts already put that in plain words.
  if (!out) throw new Error(llmHeld()?.text === r.stderr ? r.stderr : `LazyWhale gave no JSON: ${(r.stderr || r.stdout).slice(0, 200)}`);
  const d = (out.structured_output as Decision | undefined) ?? (() => { try { return JSON.parse(out.result ?? '') as Decision; } catch { return null; } })();
  if (!d) throw new Error(out.result ? L(`Claude 返回：${String(out.result).slice(0, 200)}`, `claude said: ${String(out.result).slice(0, 200)}`) : 'LazyWhale gave no decision');
  return d;
}

/** One queue per place you talk in, so a slow answer on one page does not hold up another. */
const chains = new Map<string, Promise<unknown>>();

/** Your message to LazyWhale: `focus` is the task whose page you typed it on (null on the LazyWhale page). Answered asynchronously. */
export function dispatch(text: string, focus: string | null = null) {
  const youId = addChat('you', text, { scope: focus, task: focus });
  const pendingId = addChat('lazywhale', '…', { scope: focus, task: focus, pending: true });
  const key = focus ?? '';
  const next = (chains.get(key) ?? Promise.resolve()).then(() => handle(text, focus, youId, pendingId)).catch(() => undefined);
  chains.set(key, next);
  return { ok: true };
}

async function handle(text: string, focus: string | null, youId: number, pendingId: number) {
  const done = (reply: string, task: string | null) => { if (task) tagChat(youId, task); finishChat(pendingId, reply, { task }); };
  try {
    // A task opened with "+" waits for its first instruction: on its own page, what you write is that instruction. It
    // goes straight to its session (and becomes the goal there), with no decision to make and no model call.
    if (focus && getTask(focus)?.blank) {
      setRelay(focus, text, focus);
      try { await sendToTask(focus, text, { viaChat: true }); } catch (e) { dropRelay(focus); throw e; }
      done(L(`已交给 ${focus} 的 Agent，这就是它的目标。它回复后我会告诉你。`, `I gave this to ${focus}'s session as its goal. I'll tell you when it replies.`), focus);
      return;
    }
    const d = await decide(text, focus);
    if (d.intent === 'new') {
      const plan = newTasks(d, text);
      const many = plan.length > 1;
      const made: { id: string; title: string; existed: boolean; about: string; error?: string }[] = [];
      for (const p of plan) {
        // One that fails (no folder, a session that does not start) does not take the others with it.
        try {
          const { task, existed } = await createTask({ title: p.title, goal: keepImages(p.goal, text), template: p.template, priority: p.priority, sourceUrl: p.sourceUrl, sourceKey: p.sourceKey, start: d.later !== true });
          if (made.some((m) => m.id === task.id)) continue;
          if (focus && focus !== task.id) taskEvent(focus, 'progress', L(`由此创建了 ${task.id}：${task.title}`, `Started ${task.id} from here: ${task.title}`), null);
          // A task that is already on it gets your words: all of them when that is the one thing asked, its own part otherwise.
          if (existed) { const say = many ? keepImages(p.goal, text) : text; setRelay(task.id, say, focus); await sendToTask(task.id, say, { viaChat: true }); }
          made.push({ id: task.id, title: task.title, existed, about: (p.sourceKey ?? '').replace(/^(jira|gh):/, '') });
        } catch (e) {
          if (!many) throw e;
          made.push({ id: '', title: p.title, existed: false, about: '', error: (e as Error).message });
        }
      }
      const first = made.find((m) => m.id);
      if (!many || !first) {
        const m = made[0]!;
        if (m.error) throw new Error(m.error);
        if (m.existed) done(L(`${m.id} 已经在处理这件事，我已把你的话转给它。`, `${m.id} is already on this, so I passed your message to it.`), m.id);
        else done(d.reply || (d.later ? L(`已记下，${m.id} 放在建议中，你说开始再执行。`, `Noted. ${m.id} is in suggestions and starts when you say so.`) : L(`已创建 ${m.id}，开始执行。`, `I created ${m.id} and started it.`)), m.id);
      } else {
        // Several tasks: the reply names each one (the model wrote its reply before they had numbers), and each task
        // after the first gets a line of its own, which carries the link to it and says which ticket or PR it is (the
        // titles of such a set are often alike).
        const fresh = made.filter((m) => m.id && !m.existed), old = made.filter((m) => m.existed), bad = made.filter((m) => m.error);
        const parts = [
          fresh.length ? (d.later ? L(`已记下 ${fresh.length} 个任务，放在建议中，你说开始再执行：${fresh.map((m) => m.id).join('、')}。`, `Noted ${fresh.length} tasks as suggestions; they start when you say so: ${fresh.map((m) => m.id).join(', ')}.`) : L(`已创建 ${fresh.length} 个任务，全部开始执行：${fresh.map((m) => m.id).join('、')}。`, `I created ${fresh.length} tasks and started them: ${fresh.map((m) => m.id).join(', ')}.`)) : '',
          old.length ? L(`${old.map((m) => m.id).join('、')} 已经在处理相关的事，我已把你的话转过去。`, `${old.map((m) => m.id).join(', ')} ${old.length === 1 ? 'is' : 'are'} already on ${old.length === 1 ? 'its' : 'their'} part, so I passed your message on.`) : '',
          bad.length ? L(`有 ${bad.length} 个创建失败：${bad.map((m) => `${m.title}（${m.error}）`).join('；')}。`, `${bad.length} could not be opened: ${bad.map((m) => `${m.title} (${m.error})`).join('; ')}.`) : '',
        ].filter(Boolean);
        done(parts.join(L('', ' ')), first.id);
        for (const m of made) if (m.id && m.id !== first.id) addChat('lazywhale', `${m.id}${L('：', ': ')}${m.about ? `${m.about} · ` : ''}${m.title}${m.existed ? L('（已有的任务）', ' (already open)') : ''}`, { scope: focus, task: m.id });
      }
    } else if (d.intent === 'route' && (d.task || focus)) {
      const task = d.task || focus!;
      // Its reply comes back to where you typed, summed up.
      setRelay(task, text, focus);
      try { await sendToTask(task, keepImages(d.message?.trim() || text, text), { viaChat: true }); } catch (e) { dropRelay(task); throw e; }
      done(d.reply || L(`已转给 ${task}，它回复后我会告诉你。`, `I passed it to ${task}. I'll tell you when it replies.`), task);
    } else if (d.intent === 'close' && (d.task || focus)) {
      const task = d.task || focus!;
      dropTask(task, text);
      done(d.reply || L(`${task} 已关闭，资源很快会清理。`, `${task} is closed. I'll clean up its resources now.`), task);
    } else if (d.intent === 'pin' && (d.task || focus)) {
      const task = d.task || focus!;
      const ok = setPinned(task, d.unpin !== true);
      done(!ok ? L(`没有找到 ${task}。`, `I couldn't find ${task}.`) : d.reply || (d.unpin ? L(`${task} 已取消置顶。`, `${task} is unpinned.`) : L(`${task} 已置顶，结束后也不会清理。`, `${task} is pinned. I won't clean it up when it ends.`)), task);
    } else done(d.reply || L('（没有理解你的意思，可以换个说法吗？）', "(I didn't get that. Could you put it another way?)"), d.task ?? null);
  } catch (e) {
    finishChat(pendingId, L(`出错了：${(e as Error).message}`, `Something went wrong: ${(e as Error).message}`));
  }
}

/** Rewrites a task's board title from its goal and what its session reported. One short call. */
export async function retitle(id: string, llm: 'user' | 'background' = 'user'): Promise<string> {
  const t = titleSource(id);
  if (!t) throw new Error(L('没有找到这个任务', 'No such task'));
  // The goal of a task opened from a bare link says nothing about the work; what the session reported since does.
  const done = (db.prepare("SELECT title, text FROM events WHERE task = ? AND kind = 'progress' ORDER BY id DESC LIMIT 8").all(id) as { title: string; text: string | null }[])
    .reverse().map((e) => `- ${e.title}${e.text ? `: ${e.text.replace(/\s+/g, ' ').slice(0, 240)}` : ''}`).join('\n');
  const prompt = `Write the board title for a task in ${ME}'s task cockpit: ${titleRule()}
Answer with the title only, no quotes.

Current title: ${t.title}
Goal: ${ownGoal(t.goal).slice(0, 1500)}
${t.summary ? `What the session reported: ${t.summary.slice(0, 800)}` : ''}${done ? `\nWhat the session has reported so far, oldest first (it knows the work better than the goal, which may only name a link):\n${done}` : ''}
The current title may be a placeholder written before anyone had read the ticket ("content to be confirmed"): replace it with what the work turned out to be.`;
  const r = await run(config.claude, ['-p', '--model', config.dispatchModel, '--tools', '', '--strict-mcp-config', prompt], { cwd, timeoutMs: 90_000, llm });
  const title = r.stdout.trim().split('\n')[0]?.replace(/^["「“]|["」”]$/g, '').trim() ?? '';
  if (r.code !== 0 || !title) throw new Error(L(`未能拟定标题：${(r.stderr || r.stdout).slice(0, 160)}`, `Could not write a title: ${(r.stderr || r.stdout).slice(0, 160)}`));
  setTitle(id, title);
  return title;
}

/**
 * A task opened with "+" just got its first instruction (tasks.fillBlank): one short call names it and picks its kind,
 * the way LazyWhale would have for the same words typed in the chat. The kind sets the tags (review limit, board labels);
 * the session already has the instruction and just does it.
 */
export async function nameBlank(id: string): Promise<{ title: string; template: string } | null> {
  const t = titleSource(id);
  if (!t) return null;
  const kinds = PICKABLE();
  const schema = {
    type: 'object',
    properties: {
      title: { type: 'string', description: `The board title: ${titleRule()}` },
      template: { type: 'string', enum: kinds.map((x) => x.id) },
    },
    required: ['title', 'template'],
  };
  const prompt = `${ME} opened an empty task in their task cockpit and has just given it its first instruction (below). Write its board title and pick the kind of work.

Kinds:
${kinds.map((x) => `- ${x.id}: ${x.label} — ${x.description}`).join('\n')}

The instruction:
${t.goal.slice(0, 3000)}`;
  const { r, out } = await claudeJson(['--model', config.dispatchModel, '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--json-schema', JSON.stringify(schema)], prompt, [], { cwd, timeoutMs: 90_000, llm: 'user' });
  const d = (out?.structured_output as { title?: string; template?: string } | undefined) ?? (() => { try { return JSON.parse(out?.result ?? '') as { title?: string; template?: string }; } catch { return null; } })();
  if (!d?.title?.trim()) throw new Error(L(`未能拟定标题：${(r.stderr || r.stdout).slice(0, 160)}`, `Could not name the task: ${(r.stderr || r.stdout).slice(0, 160)}`));
  const template = kinds.some((x) => x.id === d.template) ? d.template! : 'generic';
  return nameTask(id, d.title.replace(/^["「“]|["」”]$/g, '').trim(), template) ? { title: d.title.trim(), template } : null;
}

// ---------- signals ----------

const PRIORITY_RULE = `now: production is broken or at risk (an outage, wrong data, a P0/P1, a customer-facing incident), someone says they are blocked waiting on ${ME} right now, or it is due within hours. today: an ordinary request that wants an answer today (a review, a question, an approval). week: no time pressure.`;

const signalSchema = () => ({
  type: 'object',
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The group id, e.g. g1.' },
          intent: { type: 'string', enum: ['route', 'new', 'ask', 'note', 'ignore'] },
          task: { type: 'string', description: 'route: the existing task id.' },
          with: { type: 'string', description: 'new: the id of an earlier group in this batch that is the same piece of work; this group then joins that group\'s task instead of getting its own.' },
          title: { type: 'string', description: `new or ask: the board title: ${titleRule()}` },
          goal: { type: 'string', description: 'new or ask: the instruction for the task session, with the link, what is asked, and what the context shows. For ask: who asks what, where, and what the answer depends on.' },
          template: { type: 'string', enum: PICKABLE().map((t) => t.id) },
          priority: { type: 'string', enum: ['now', 'today', 'week'], description: `new or ask, or route when the new message makes the task urgent: ${PRIORITY_RULE}` },
          why: { type: 'string', description: `One short ${zh() ? 'Chinese' : 'English'} line for ${ME}, in your own voice as LazyWhale their assistant (first person ${zh() ? '我' : 'I'} where natural): why it went there.` },
        },
        required: ['id', 'intent', 'why'],
      },
    },
  },
  required: ['decisions'],
});

export type { SignalDecision, SignalGroup } from '../../core/contracts.ts';
import type { SignalDecision, SignalGroup } from '../../core/contracts.ts';
import { ownGoal, pickBoard } from '../../core/board.ts';

// Who each task is with and which tickets it is about, so a short follow-up ("can you review again?") from the same
// person lands on the task already handling them instead of becoming a second task (M-56 duplicated M-55).
const people = (id: string) => [...new Set((db.prepare('SELECT author FROM signals WHERE task = ? AND author IS NOT NULL').all(id) as { author: string }[]).map((r) => r.author))];
// Read from the goal without what was read around its messages (ownGoal): otherwise the board says a task is on a
// ticket that only an earlier message of the same person named, and the classifier routes that ticket's messages there.
export const boardTickets = (t: { id: string; title: string; goal: string; sourceKey: string | null }) => {
  const before = t.sourceKey ? (db.prepare('SELECT title FROM tasks WHERE source_key = ? AND id != ?').all(t.sourceKey, t.id) as { title: string }[]).map((x) => x.title).join(' ') : '';
  return [...new Set([...`${t.title} ${ownGoal(t.goal)} ${before}`.matchAll(/\b([A-Z][A-Z0-9]+-\d+)\b/g)].map((m) => m[1]))].slice(0, 6);
};
const withWho = (t: { id: string; title: string; goal: string; sourceKey: string | null }) => {
  const p = people(t.id); const k = boardTickets(t);
  return `${p.length ? ` | with: ${p.join(', ')}` : ''}${k.length ? ` | tickets: ${k.join(', ')}` : ''}`;
};

/**
 * Where new signals go: a live task they belong to (route), a new suggested task when they ask the user to do
 * something (new), a reply task when someone asks the user directly and waits for the answer (ask), or a
 * note for the user to read (note: a heads-up nobody waits on).
 * One decision per group. `history`: how he handled earlier messages, as examples.
 */
export async function classifySignals(groups: SignalGroup[], history: string[] = []): Promise<SignalDecision[]> {
  // Resident tasks (kept awake from the page) take only their own events: an OPS-ticket
  // comment is not watch work.
  // Every task the messages name is on the list, whatever its number (core/board.ts).
  const said = groups.map((g) => `${g.signals.map((s) => `${s.sourceKey ?? ''} ${s.title}\n${s.text}`).join('\n')}\n${g.context ?? ''}`).join('\n');
  const tasks = pickBoard(listTasks().filter((t) => !t.resident && !['archived', 'dropped'].includes(t.state)), said);
  const board = tasks.map((t) => `${t.id} [${t.state}] (${t.template}) ${t.title}${t.sourceUrl ? ` <${t.sourceUrl}>` : ''}${withWho(t)}${t.next ? ` | next (${t.next.owner}): ${t.next.text.slice(0, 120)}` : ''}${t.summary ? ` | so far: ${t.summary.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`).join('\n') || '(no tasks)';
  const items = groups.map((g) => `Group ${g.id}:\n${g.signals.map((s) => `- ${s.source} ${s.kind} | from ${s.author ?? '?'} | ${s.title}${s.url ? ` <${s.url}>` : ''}\n  ${clip(s.text, 600)}`).join('\n')}${g.context ? `\n  Context LazyWhale read:\n${g.context}` : ''}`).join('\n\n');
  const prompt = `You are the LazyWhale dispatcher for ${ME}, ${ROLE}. New messages arrived from GitHub, Jira, Slack and mail, grouped by what they are about. Decide once per group, using its context (the thread before it, the ticket, the PR) to tell what a short message means:
- route: it belongs to a task on the board (same PR, ticket, thread or clearly the same work).
  A task is on the board in any state: one that is waiting or sleeping still owns its work, and a new round of review comments or follow-up requests on its ticket or PR goes to it.
  A short follow-up from someone a live task is already handling ("can you review again?", "updated, pls take a look", "any news?") is that task: route it there, don't make a second task. Only make a new task when it is clearly a different piece of work.
- new: it asks ${ME} to do something real (review, investigate, decide with research, write something). Write a title and a goal for a task session; pick a template and a priority. If an earlier group in this batch is the same piece of work, name it in "with" instead of making a second task.
- ask: someone asks ${ME} directly and waits for the answer: a question, a confirmation or a choice that only ${ME} can give ("can you confirm…", "are we shipping X as a hotfix?", "which one do you want?"). If a task on the board covers it, route it there instead. Otherwise LazyWhale starts a reply task at once: it checks the facts and puts a draft reply on ${ME}'s page for approval. Write a title (what is asked) and a goal.
- note: ${ME} should see it, but nobody waits on an answer from them: a heads-up, a decision others made, a link to read, a small thing to do themselves. It is shown to them.
- ignore: nothing is needed from ${ME} (FYI, thanks, a status update, an acknowledgement, small talk, bot noise, a closed or merged PR). It is filed and never shown.
  GitHub messages are never a note: anything one needs goes to a task (route or new); otherwise ignore.

Priority: ${PRIORITY_RULE}

Templates:
${PICKABLE().map((t) => `- ${t.id}: ${t.label} — ${t.description}`).join('\n')}

Board:
${board}
${history.length ? `
How ${ME} handled earlier messages (newest first). Follow what these show: the kind of message they only read is a note, the kind they hand back to LazyWhale or have done is a task, the kind they decline is not worth a task. A message that asks them something directly is ask, even if an earlier one like it was a note.
${history.join('\n')}
` : ''}${peopleNotes()}
Messages:
${items}`;
  const r = await run(config.claude, ['-p', '--model', config.dispatchModel, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
    '--json-schema', JSON.stringify(signalSchema()), prompt], { cwd, timeoutMs: 180_000 });
  const out = JSON.parse(r.stdout) as { structured_output?: { decisions: SignalDecision[] } };
  if (!out.structured_output) throw new Error('no decisions');
  return out.structured_output.decisions;
}
