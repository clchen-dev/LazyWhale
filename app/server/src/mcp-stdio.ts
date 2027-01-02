// The LazyWhale MCP server (stdio). Claude Code starts one per task session (LazyWhale passes it with --mcp-config); it
// forwards each tool call to the LazyWhale server. The task and session come from LAZYWHALE_TASK / LAZYWHALE_SESSION, which the
// session's launch script exports.
import './core/oldNames.ts';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ACTIONS, LEGACY, PROPOSABLE } from './core/actions.ts';
import { inSteps } from './core/longWait.ts';

/** The classes a session may propose, each with what it means (an older name such as slack.post is still accepted). */
const CLASS_HELP = `What it is, by what it does, not by the system: ${PROPOSABLE.map((c) => `${c} = ${ACTIONS[c].label}`).join('; ')}. A push, a review or a ticket comment has the same class whatever system it goes to.`;

const DATA = process.env.LAZYWHALE_DATA ?? join(homedir(), '.local/state/lazywhale');
const BASE = process.env.LAZYWHALE_URL ?? 'http://127.0.0.1:8860';
// An empty value is none (`LAZYWHALE_SESSION=` must not fall through to another task's id).
const TASK = process.env.LAZYWHALE_TASK || null;
/** What the sessions call the person LazyWhale works for (config me.short, passed in by sessions.ts). */
const ME = process.env.LAZYWHALE_ME || 'the user';
const SESSION = process.env.LAZYWHALE_SESSION || null;
const secret = () => readFileSync(join(DATA, 'hook-secret'), 'utf8').trim();

async function call<T>(path: string, body: Record<string, unknown>, timeoutMs = 30_000, stop?: AbortSignal): Promise<T> {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ws-secret': secret() },
    body: JSON.stringify({ task: TASK, session: SESSION, cwd: process.cwd(), ...body }),
    signal: stop ? AbortSignal.any([stop, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `LazyWhale answered ${res.status}`);
  return json;
}

interface Asked { id?: string; status: string; answer: string | null }
/** Waits for the answer to a question; stops when the agent no longer waits for this tool. */
const answerTo = (id: string, seconds: number, stop?: AbortSignal) =>
  inSteps(seconds, (s) => call<Asked>('/api/mcp/answer', { id, waitSeconds: s }, (s + 30) * 1000, stop), (r) => r.status !== 'open');

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });
const fail = (e: unknown) => ({ ...text(`LazyWhale error: ${(e as Error).message}`), isError: true });
const claim = z.object({ claim: z.string().describe(`One fact the action rests on, as a full sentence ${ME} can read with no other context: say what the thing is and why it matters to this action ("The branch has only this ticket's 2 commits on top of the release line", not "1783706400 is 2026-07-10 18:00 UTC").`), source: z.string().describe(`Where it comes from: a link, file:line, query, or "${ME} said".`) });

// Tools of plugins that are not running (core/plugins.ts `tools`) are not offered: asked once at start; with LazyWhale
// unreachable every tool is offered (a call then fails with the usual error).
const offTools = await fetch(BASE + '/api/plugins/tools-off', { signal: AbortSignal.timeout(5000) })
  .then((r) => (r.ok ? (r.json() as Promise<string[]>) : []))
  .then((list) => new Set(Array.isArray(list) ? list : []))
  .catch(() => new Set<string>());
interface PluginTool { name: string; title: string; description: string; inputSchema: unknown; readOnly?: boolean; instruction: string | null }
const pluginTools = await fetch(BASE + '/api/plugins/tools', { signal: AbortSignal.timeout(5000) })
  .then((r) => (r.ok ? (r.json() as Promise<PluginTool[]>) : []))
  .then((list) => (Array.isArray(list) ? list : []))
  .catch((): PluginTool[] => []);
/** An instruction line "- tool:" (or "- a / b:") is left out when its tool is off. */
const forOn = (t: string) => t.split('\n').filter((l) => {
  const m = /^- ([a-z_]+)(?: \/ ([a-z_]+))?:/.exec(l);
  return !m || !(offTools.has(m[1]!) || (m[2] !== undefined && offTools.has(m[2])));
}).join('\n');

const server = new McpServer({ name: 'lazywhale', version: '1.0.0' }, {
  instructions: forOn(`LazyWhale is ${ME}'s task cockpit. You are working on one task (${TASK ?? 'unknown'}). Use these tools so their page stays current and their decisions reach you:
- propose_action: right before any outward write (Slack, Jira, Confluence, GitHub comment/review/PR, git push, CI or deploy job), with the exact content, your confidence and the claims behind it. Its background and does are the first two lines of the card ${ME} decides from: write them for someone who has not followed this task.
- propose_plan: when the task needs three or more outward writes of one kind (the same status change on many tickets, a fixed comment on each of them, a push per repository), hand them all in as one plan before making any of them, instead of a card each: ${ME} decides the whole set on one card. Each item is the call written out whole. Not for a review or approval of a pull request, a Slack message, a mail or a new pull request: those stay calls of their own with propose_action.
- Who is who on the page: everything you write for it (a question, its options and detail, a card's background and does, progress) is read on a page where "you" (你) is always ${ME} and nobody is "I" (我). Call yourself "the session" (Agent) and LazyWhale "LazyWhale". An option says who acts: "你自己写" / "Agent 起草一份" ("You write it" / "The session drafts it"), never "我自己写" / "你起草一份". Then make the call; the action gate holds it for ${ME} and LazyWhale messages you when it is approved or rejected.
- ask_user: decisions that are their. Prefer wait_seconds 0 and keep working; the answer is typed into this session when it comes.
- report_progress: each milestone, with the next step and who owns it.
- add_evidence: every link, query, number or log line you rely on.
- show_page: every report, comparison or draft ${ME} should look at is a local web page unless they ask for something else. Make one .html file with what it needs beside it, in a folder of its own, then call this: LazyWhale keeps it, lists it on the task's overview and opens it in their browser. Publish a page on the internet only when ${ME} asks for that.
- request_resource: anything you start or create outside your task folder (a server, a port, a folder), so teardown releases it.
- action_done: after an approved step the gate cannot see (a land job or a click in a browser), with its outcome; without it LazyWhale cannot tell the step was done. One outward write per command: never chain two (two gh pr review, a push and a gh pr create) in one line.
- withdraw_action: an action you no longer want sent. To change one, make the call again with the new content (it replaces the old card).
- report_done: when the goal is met. If your part is done but the work behind it is not (the ticket still needs a step, by you or anyone), say what is left in the left field: the task then stays open instead of being cleaned up, and LazyWhale wakes you to look at it again (say when with check_in_hours).
- follow_up: when the task waits on someone or something, say when to look again and what it waits for; LazyWhale wakes you then. In follow_up and in report_done with left, set on_user: true when the step that is left is the user's own (then it shows as a card on their waiting page and is not chased), false when it is anyone or anything else. A task that waits for nothing must not be left asleep: report it done. LazyWhale ends a task whose tickets and PRs have all ended, or that sleeps with nothing named to wait for, and the user can reopen a cleaned-up task.
- report_test_result: the AI tester's run on the ticket (running, then its verdict), shown on the overview.${pluginTools.filter((t) => t.instruction).map((t) => `\n- ${t.instruction}`).join('')}`),
});
// Every tool is registered as usual; at the end those of plugins that are not running are disabled (not listed, not callable).
const registered = new Map<string, { disable: () => void }>();
{
  const original = server.registerTool.bind(server) as (...a: unknown[]) => { disable: () => void };
  (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (...a: unknown[]) => {
    const t = original(...a);
    registered.set(String(a[0]), t);
    return t;
  };
}

/**
 * "I" in a text for the page, outside quoted speech: on the page "you" is the user and nobody is "I", so a first person
 * there (the session's, or the user's put into a button's mouth) cannot be told apart. Returns the offending piece.
 */
function firstPerson(...texts: (string | undefined)[]): string | null {
  for (const t of texts) {
    if (!t) continue;
    const bare = t.replace(/[“"「『][^”"」』]*[”"」』]|`[^`]*`/g, ' ');
    const m = /我(?!们)|\bI\b(?!\/O)|\bI'(ll|m|ve|d)\b|\b[Mm]y\b|\bmyself\b/.exec(bare);
    if (m) return bare.slice(Math.max(0, m.index - 12), m.index + 14).trim();
  }
  return null;
}
const WHO = `On ${ME}'s page "you" (你) is always ${ME} and nobody is "I" (我): call yourself "the session" (Agent) and LazyWhale "LazyWhale", and let an option say who acts ("你自己写" / "Agent 起草一份"). Say it again that way.`;

/** Options that only say again what the card's own buttons do. */
const SAME_AS_BUTTONS = /^(要改|改一下|修改|再改|不发|先不发|拒绝|取消|算了|edit\b|change it|revise|reject|don'?t send|do not send|cancel|no\b|hold off)/i;

server.registerTool('propose_action', {
  title: 'Propose an outward action',
  description: `Declare an outward write before you make it: what it is, the exact content, your confidence (0–1) and the claims it rests on. LazyWhale attaches this to the call the gate holds, so ${ME} sees why. Call it, then make the real call.`,
  inputSchema: {
    action_class: z.enum([...PROPOSABLE, ...Object.keys(LEGACY)] as [string, ...string[]]).describe(CLASS_HELP),
    target: z.string().describe('What it touches: Jira key, owner/repo#PR, channel id, branch.'),
    content: z.string().describe('Exactly what will be sent (message, comment body, command).'),
    confidence: z.number().min(0).max(1).describe('How sure you are this is right and wanted, 0–1. Be honest: 0.9+ only when every claim is checked.'),
    claims: z.array(claim).max(12).default([]),
    background: z.string().min(12).max(400).describe(`The card's first line, in the language your role tells you to use with ${ME}: the situation, in one or two sentences, for someone who has not followed this task. Who asked or what happened, and where it stands ("Max Hill reviewed PR #3845 and asks for a test of the close path before he approves"). Not what you are about to send, and no ids without what they are.`),
    does: z.string().min(8).max(300).describe(`The card's second line, same language, one sentence: what happens when ${ME} approves, and who sees it ("Pushes one test-only commit to the PR's branch"). Do not restate the content of the message: the card shows the text itself.`),
    why: z.string().optional().describe('One line: why this action now.'),
    choice: z.object({
      question: z.string().describe(`The decision, one plain sentence, in the language your role tells you to use with ${ME}.`),
      options: z.array(z.object({
        label: z.string(), description: z.string().optional(),
        sends: z.boolean().describe('true for the one option that means "send this action as drafted"'),
        recommended: z.boolean().optional(),
      })).min(2).max(4),
    }).optional().describe(`Only for a real decision between different courses (fix it on this release line now, or keep it as it is and open a follow-up). Never to ask whether to send this as drafted: the card always has Approve, Edit and Reject. When this action carries out one answer to a decision that is ${ME}'s, put the decision here instead of a separate ask_user: their card shows the options as buttons. Exactly one option has sends=true; picking another sends you back with their choice.`),
    needs_answer: z.array(z.string()).max(6).optional().describe(`Ids of questions you asked with ask_user ("ask-1a2b3c4d") whose answer decides what this card sends (which release lines a ticket field lists, who a message goes to). The card then tells ${ME} to answer the question first, and when the answer comes you are told to check this card against it. Use it when one answer bears on several cards; a decision that is about this one card alone goes in \`choice\` instead.`),
    after: z.array(z.string()).max(12).optional().describe(`Action ids (A-12) of cards of this task that must go out before this one: it rests on them (a message that says the reviews are in), or it only works after them (a PR after its push). ${ME} can approve this card only once every one of them is decided, and LazyWhale lets its call through only after they went out. Leave it out for an action that stands on its own.`),
  },
}, async (a) => {
  try {
    if (a.choice && a.choice.options.filter((o) => o.sends).length !== 1) return fail(new Error('choice needs exactly one option with sends=true'));
    const fp = firstPerson(a.background, a.does, a.choice?.question, ...(a.choice?.options.flatMap((o) => [o.label, o.description]) ?? []));
    if (fp) return fail(new Error(`First person in the card's text ("${fp}"). ${WHO}`));
    // "Send as drafted / change it / do not send" is Approve, Edit and Reject said again: two rows of buttons for one decision.
    if (a.choice && a.choice.options.filter((o) => !o.sends).every((o) => SAME_AS_BUTTONS.test(o.label.trim()))) return fail(new Error(`Leave choice out: its other options (${a.choice.options.filter((o) => !o.sends).map((o) => o.label).join(' / ')}) are what the card's own Edit and Reject buttons do. A choice is for a decision between different courses of action.`));
    await call('/api/mcp/propose', { actionClass: a.action_class === 'other' ? undefined : a.action_class, target: a.target, content: a.content, confidence: a.confidence, claims: a.claims, why: a.why, choice: a.choice, after: a.after, needsAnswer: a.needs_answer, background: a.background, does: a.does });
    return text(`Recorded. Now make the call; the gate will hold it for ${ME} and give you an action id. Do not retry it until LazyWhale tells you it was approved.`);
  } catch (e) { return fail(e); }
});

// ---------- claude.ai connectors through the primary account (core/accountConnector.ts) ----------
server.registerTool('connector', {
  title: 'Use a claude.ai connector of the primary account',
  description: `Makes one call of a claude.ai connector tool (Slack, Gmail, Atlassian, Google …) or report tool (mcp__claude-artifacts__…) on ${ME}'s primary Claude account and returns its answer. Use it when LazyWhale refuses a connector or report call because this session runs on another account, or when such a session does not have the connector; a session on the primary account calls the connector itself. Also use it, from any session, when ${ME} wants something read or sent with another of their Claude accounts: name it in account. The rules are those of the call it makes: propose_action before a write, which waits as a card.`,
  inputSchema: { tool: z.string().describe('The full tool name, e.g. mcp__claude_ai_Slack__slack_read_thread'), input: z.record(z.string(), z.unknown()).default({}).describe("That tool's input, as you would give it"),
    account: z.string().optional().describe(`Only when it must be another Claude account of ${ME}'s than the primary: its email. The apps are then the ones connected in that account, and a write always waits as a card that names the account. An email LazyWhale does not know is answered with the accounts there are and their apps.`) },
}, async (a) => { try { return text((await call<{ text: string }>('/api/mcp/connector', { tool: a.tool, input: a.input, account: a.account }, 200_000)).text); } catch (e) {
  // LazyWhale stopped or took too long in the middle of it; the call itself goes on without it.
  const lost = e instanceof TypeError || (e as Error).name === 'TimeoutError';
  return fail(lost ? new Error(`${(e as Error).message}. The ${a.tool} call may have taken effect: check before you make it again.`) : e);
} });

server.registerTool('propose_plan', {
  title: 'Hand in a plan: several outward writes decided on one card',
  description: `Hand in the whole set of outward writes of one job (close these 40 tickets, put this comment on each, push these three branches) before making any of them. ${ME} sees one plan card that lists every item, approves it as a whole or without some items, and then you make each call exactly as you listed it. Use it for three or more writes of a kind. What an item may be: an action LazyWhale knows from the action catalog; text people read only as a Jira or Confluence comment (its full text is shown on the card). Never in a plan: a review or approval of a pull request, a Slack message or a mail, a new pull request, a force push, a step done in a browser. A plan with an item that cannot be in one is not taken, and you are told which: take those out, hand the plan in again, and make them as calls of their own. A plan needs no propose_action per item.`,
  inputSchema: {
    title: z.string().min(8).max(160).describe(`One line, in the language your role tells you to use with ${ME}, that says what the whole set does: "Close the 122 legacy tickets that are QA Verified".`),
    reason: z.string().min(12).max(1200).describe(`Why this set, now, for someone who has not followed the task: who asked, how the items were chosen, what was checked. Same language.`),
    items: z.array(z.object({
      command: z.string().optional().describe('A shell command, exactly as you will run it: one outward write, naming its target itself (cd <repo> && git push origin <branch>; gh … -R owner/repo).'),
      tool: z.string().optional().describe('For a connector call instead of a command: the full tool name, e.g. mcp__claude_ai_Atlassian__transitionJiraIssue.'),
      input: z.record(z.string(), z.unknown()).optional().describe("That tool's whole input, exactly as you will give it: the call must equal it in every field."),
      after: z.array(z.number().int().min(1)).max(20).optional().describe('The numbers (from 1, in this list) of the items that must go out before this one: the comment before the status change.'),
    })).min(2).max(300).describe('Every write of the job, each as the call you will make. Give either command, or tool with input.'),
    hours: z.number().min(1).max(168).optional().describe('How long the approval is good for once given; 24 when left out, 168 at most.'),
  },
}, async (a) => {
  try {
    const fp = firstPerson(a.title, a.reason);
    if (fp) return fail(new Error(`First person in the plan's text ("${fp}"). ${WHO}`));
    const r = await call<{ ok: boolean; text?: string; error?: string }>('/api/mcp/plan', a, 180_000);
    return text(r.text ?? r.error ?? 'Recorded.');
  } catch (e) { return fail(e); }
});

server.registerTool('withdraw_plan', {
  title: 'Withdraw a plan',
  description: `Take back a plan you handed in (waiting for ${ME}, or approved with items left) that is no longer wanted. To change a waiting plan instead, hand it in again with the same title: it replaces the old one.`,
  inputSchema: { id: z.string().describe('The plan id, e.g. P-3.'), reason: z.string().describe(`One line, in the language your role tells you to use with ${ME}: why it is no longer needed.`) },
}, async (a) => {
  try { const r = await call<{ ok: boolean; error?: string }>('/api/mcp/withdraw-plan', a); return text(r.ok ? `${a.id} withdrawn; it is gone from ${ME}'s page and none of its items is approved.` : `Not withdrawn: ${r.error}`); } catch (e) { return fail(e); }
});

server.registerTool('withdraw_action', {
  title: 'Withdraw a held action',
  description: `Take back an action the gate is holding for ${ME} (pending, or approved but not sent yet) that you no longer want to send. To change its content instead, just make the call again with the new content: LazyWhale replaces the old card.`,
  inputSchema: { id: z.string().describe('The action id, e.g. A-15.'), reason: z.string().describe(`One line, in the language your role tells you to use with ${ME}: why it is no longer needed.`) },
}, async (a) => {
  try { const r = await call<{ ok: boolean; error?: string }>('/api/mcp/withdraw', a); return text(r.ok ? `${a.id} withdrawn; it is gone from ${ME}'s page.` : `Not withdrawn: ${r.error}`); } catch (e) { return fail(e); }
});

server.registerTool('action_done', {
  title: 'Report a declared step as done',
  description: `Tell LazyWhale that an approved step the gate cannot see (a land job or a button pressed in a browser, anything you only declared with propose_action) was carried out. LazyWhale cannot tell otherwise and puts the card back on ${ME}'s page as not done. Not for calls the gate sees (gh, git push, Slack, Jira): those are marked done by the call itself. Only after the approval, never before.`,
  inputSchema: { id: z.string().describe('The action id, e.g. A-15.'), result: z.string().describe('The outcome in one line, with what proves it: the job id, a link, the state it reached.') },
}, async (a) => {
  try { const r = await call<{ ok: boolean; error?: string }>('/api/mcp/action-done', a); return text(r.ok ? `${a.id} recorded as done.` : `Not recorded: ${r.error}`); } catch (e) { return fail(e); }
});

server.registerTool('withdraw_question', {
  title: 'Withdraw a question',
  description: `Take back a question you put on ${ME}'s page with ask_user that no longer needs their answer (they told you directly, or it is moot).`,
  inputSchema: { id: z.string().describe('The question id, e.g. ask-1a2b3c4d.'), reason: z.string().describe(`One line, in the language your role tells you to use with ${ME}: why it is no longer needed.`) },
}, async (a) => {
  try { const r = await call<{ ok: boolean; error?: string }>('/api/mcp/withdraw-question', a); return text(r.ok ? `${a.id} withdrawn; it is gone from ${ME}'s page.` : `Not withdrawn: ${r.error}`); } catch (e) { return fail(e); }
});

server.registerTool('ask_user', {
  title: `Ask ${ME}`,
  description: `Put a question or decision on ${ME}'s LazyWhale page. Returns the answer if it arrives within wait_seconds, else an id for get_answer (and the answer is typed into this session when it comes).`,
  inputSchema: {
    question: z.string().min(3).describe(`The question, one plain sentence, in the language your role tells you to use with ${ME}.`),
    detail: z.string().optional().describe('Context they need to decide (markdown, a few lines).'),
    options: z.array(z.object({ label: z.string(), description: z.string().optional(), recommended: z.boolean().optional() })).max(6).optional(),
    blocking: z.boolean().default(true).describe('true if your work is stopped until they answer.'),
    wait_seconds: z.number().int().min(0).max(3000).default(0),
  },
}, async (a, { signal }) => {
  try {
    const fp = firstPerson(a.question, a.detail, ...(a.options?.flatMap((o) => [o.label, o.description]) ?? []));
    if (fp) return fail(new Error(`First person in the question ("${fp}"). ${WHO}`));
    const { id } = await call<{ id: string }>('/api/mcp/ask', { question: a.question, detail: a.detail, options: a.options, blocking: a.blocking });
    const r = { id, answer: a.wait_seconds ? (await answerTo(id, a.wait_seconds, signal)).answer : null };
    return text(r.answer !== null ? `${ME} answered: ${r.answer}` : `No answer yet (id ${r.id}). Carry on with work that doesn't depend on it; the answer will be typed into this session.`);
  } catch (e) { return fail(e); }
});

server.registerTool('get_answer', {
  title: 'Get the answer to an earlier question',
  description: 'Check (and optionally wait for) the answer to a question asked with ask_user.',
  inputSchema: { id: z.string(), wait_seconds: z.number().int().min(0).max(3000).default(0) },
}, async (a, { signal }) => {
  try {
    const r = await answerTo(a.id, a.wait_seconds, signal);
    return text(r.status === 'dismissed' ? 'They dismissed the question.' : r.status === 'ignored' ? 'They set the question aside without answering; they may have told you directly in the session.'
      : r.status === 'withdrawn' ? 'The question was withdrawn.' : r.status === 'unknown' ? `No question ${a.id} of this task.` : r.answer ? `${ME} answered: ${r.answer}` : 'Still waiting.');
  } catch (e) { return fail(e); }
});

server.registerTool('report_progress', {
  title: 'Report progress',
  description: 'Record a milestone on the task timeline and set the next step shown on the board.',
  inputSchema: {
    title: z.string().describe(`What happened, one line, in the language your role tells you to use with ${ME}.`),
    detail: z.string().optional(),
    next: z.string().optional().describe('The next step, one short line.'),
    owner: z.enum(['claude', 'you', 'none']).default('claude').describe(`Who the next step is for ("you" = ${ME}).`),
    url: z.string().url().optional(),
    task_title: z.string().max(120).optional().describe(`Only when the task's own title on ${ME}'s board is a placeholder or wrong (it was written before the ticket was read: "Fix BUG bug (subject to come from the ticket)"): the real title, the ticket key and what it is about, one line. Every card of the task shows this title, so set it as soon as you have read the ticket.`),
  },
}, async (a) => {
  try { await call('/api/mcp/event', { kind: 'progress', title: a.title, text: a.detail, next: a.next, owner: a.owner, url: a.url, taskTitle: a.task_title }); return text('Recorded.'); } catch (e) { return fail(e); }
});

server.registerTool('add_evidence', {
  title: 'Add evidence',
  description: 'Attach a link, query, number or log lines to the task. Grafana links must have an absolute time range. Redact secrets.',
  inputSchema: {
    kind: z.enum(['grafana', 'loki', 'metric', 'log', 'link', 'note']),
    title: z.string(),
    url: z.string().url().optional(),
    text: z.string().optional(),
  },
}, async (a) => {
  try { await call('/api/mcp/event', { kind: 'evidence', tag: a.kind, title: a.title, url: a.url, text: a.text }); return text('Added.'); } catch (e) { return fail(e); }
});

server.registerTool('show_page', {
  title: 'Show a page',
  description: `Show ${ME} a web page you made: LazyWhale keeps it with everything in its folder, lists it on the task's overview and opens it in their browser. Call it when the page is finished, and again after a change they should see.`,
  inputSchema: { path: z.string().describe("The .html file, in the task's folder. Give it a folder of its own (index.html, with its images beside it) and a <title> that says what it is.") },
}, async (a) => {
  try {
    const r = await call<{ path: string; opened: boolean }>('/api/mcp/page', { path: a.path });
    return text(`${r.opened ? `Opened in ${ME}'s browser` : `On the task's overview; ${ME} opens it there`}. Kept at ${r.path}`);
  } catch (e) { return fail(e); }
});

server.registerTool('request_resource', {
  title: 'Register a resource',
  description: 'Tell LazyWhale about something you started or created outside your task folder, so teardown releases it: a process (pid), a listening port, a folder.',
  inputSchema: {
    kind: z.enum(['process', 'port', 'dir']),
    handle: z.string().describe('pid, port number, or absolute folder path'),
    note: z.string().optional(),
  },
}, async (a) => {
  try { const r = await call<{ ok: boolean; error?: string }>('/api/mcp/resource', a); return text(r.ok ? 'Registered; released at teardown.' : `Not registered: ${r.error}`); } catch (e) { return fail(e); }
});

server.registerTool('report_done', {
  title: 'Report the task done',
  description: `The goal is met. Give a short summary (in the language your role tells you to use with ${ME}, conclusion first, with links). Without \`left\`, LazyWhale releases the task's worktree and processes after a grace period, so push or publish anything worth keeping first.`,
  inputSchema: {
    summary: z.string().min(5),
    check_in_hours: z.number().min(0.25).max(720).optional().describe('With `left`: in how many hours LazyWhale should wake you to look at this again (e.g. 24 to see whether the PR landed). Left out, LazyWhale picks a time itself.'),
    waiting_on: z.string().optional().describe('With `left`: who or what the task waits for, a few words (e.g. "Lee to land #3401").'),
    on_user: z.boolean().optional().describe(`true when what is left is ${ME}'s own step (a decision, an approval outside LazyWhale, something only they can run), false when it is anyone or anything else. When true the task shows as a card on ${ME}'s waiting page and is not chased; when false LazyWhale looks again at the time you gave.`),
    links: z.array(z.object({ label: z.string().max(60).describe('What it is, a few words: "Coverage report", "Fix PR on 11D".'), url: z.string().url() })).max(8).optional().describe(`What you produced that ${ME} will want to open: a report page (a claude.ai artifact link), the PRs, the ticket. They are shown as buttons on the card that tells ${ME} the task is done, so put every report or page you made here.`),
    left: z.string().optional().describe(`What is still not done on the ticket or the work behind this task, and who must do it (in the language your role tells you to use with ${ME}, one or two sentences), e.g. "someone with pci-prod access still has to run tenant_info/update on pci-a, then update the ticket". Leave it out only when nothing at all is left. With it, the task stays open (asleep when idle) until ${ME} closes it; a review or reply task that ${ME} did not mark to be followed up ends instead, with what is left on record.`),
  },
}, async (a) => {
  try {
    const r = await call<{ ok: boolean; open?: boolean; graceMin: number; blockers: string[] }>('/api/mcp/done', { summary: a.summary, left: a.left, checkInHours: a.check_in_hours, waitingOn: a.waiting_on, onUser: a.on_user, links: a.links });
    if (!r.ok) return text('This task is not live any more.');
    if (a.left && !r.open) return text(`Recorded. Your part is done and what is left is someone else's, so this task ends here: ${ME} did not ask for it to be followed up, and a new request or message starts a new task.${r.blockers.length ? ` Teardown will stop on work that is not pushed:\n${r.blockers.join('\n')}\nPush it (through the gate) or tell ${ME} it can be dropped.` : ''} Teardown in ${r.graceMin} minutes unless ${ME} says more.`);
    if (r.open) return text(`Recorded. The task stays open because something is left; it sleeps when idle and wakes when ${ME} or a new signal comes, and LazyWhale wakes you to look at it again at the follow-up time. Do not call report_done again unless there is new progress.`);
    return text(r.blockers.length
      ? `Recorded, but teardown will stop on work that is not pushed:\n${r.blockers.join('\n')}\nPush it (through the gate) or tell ${ME} it can be dropped. Teardown is in ${r.graceMin} minutes.`
      : `Done. Teardown in ${r.graceMin} minutes unless ${ME} says more.`);
  } catch (e) { return fail(e); }
});

server.registerTool('follow_up', {
  title: 'Set the next follow-up',
  description: `The task is not finished and waits on someone or something (a PR to land, a reply, a deploy). Say when LazyWhale should wake you to look again and what it waits for. LazyWhale moves the time into ${ME}'s working hours. Call it before you go idle whenever anything is left.`,
  inputSchema: {
    in_hours: z.number().min(0.25).max(720).describe('In how many hours to look again.'),
    waiting_on: z.string().describe(`Who or what the task waits for, a few words, in the language your role tells you to use with ${ME}.`),
    on_user: z.boolean().optional().describe(`true when what is left is ${ME}'s own step (a decision, an approval outside LazyWhale, something only they can run), false when it is anyone or anything else. When true the task shows as a card on ${ME}'s waiting page and is not chased; when false LazyWhale looks again at the time you gave.`),
  },
}, async (a) => {
  try { const r = await call<{ ok: boolean; at?: string; error?: string; ended?: boolean; graceMin?: number }>('/api/mcp/follow', { inHours: a.in_hours, waitingOn: a.waiting_on, onUser: a.on_user }); return text(r.ended ? `Recorded what it waits for. This task ends here: your part is done, nothing of it waits on ${ME}, and ${ME} did not ask for it to be followed up (a new request or message starts a new task). Teardown in ${r.graceMin} minutes unless ${ME} says more; push anything unpushed now.` : r.ok ? `Set: LazyWhale wakes you at ${r.at} to look again.` : `Not set: ${r.error}`); } catch (e) { return fail(e); }
});

// The plugins' tools (docs/PLUGIN-SPEC.md): their manifests say what they are; the server hands each call to the plugin.
for (const t of pluginTools) {
  const schema = z.fromJSONSchema(t.inputSchema as Parameters<typeof z.fromJSONSchema>[0]) as z.ZodObject;
  server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: schema.shape, ...(t.readOnly ? { annotations: { readOnlyHint: true } } : {}) },
    async (args: Record<string, unknown>) => { try { return text((await call<{ text: string }>(`/api/mcp/tool/${t.name}`, { args }, 65_000)).text); } catch (e) { return fail(e); } });
}

server.registerTool('get_task', {
  title: 'This task',
  description: 'The task you work on: title, goal, state, pending actions and open questions.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => {
  try { const r = await call<{ text: string }>('/api/mcp/task', {}); return text(r.text); } catch (e) { return fail(e); }
});

for (const [name, tool] of registered) if (offTools.has(name)) tool.disable();

// The tools the user added on the Connectors page (core/addedTools.ts). They keep their own JSON schema and get the
// arguments as given, so they are answered beside the registered ones, not registered.
interface AddedDef { name: string; description: string; inputSchema: { type: 'object' } }
interface Added { stamp: string; tools: AddedDef[] }
let added: Added = { stamp: '', tools: [] };
const ask = (ms: number) => call<Added>('/api/mcp/added-wait', { seen: added.stamp }, ms).then((r) => { if (typeof r.stamp === 'string' && Array.isArray(r.tools)) added = r; });
await ask(5000).catch(() => undefined);
type Handler = (req: unknown, extra: unknown) => Promise<unknown>;
const own = (server.server as unknown as { _requestHandlers: Map<string, Handler> })._requestHandlers;
const list = own.get('tools/list')!, run = own.get('tools/call')!;
server.server.setRequestHandler(ListToolsRequestSchema, async (req, extra) => {
  const r = await list(req, extra) as { tools: AddedDef[] };
  return { ...r, tools: [...r.tools, ...added.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))] };
});
server.server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  // Also one that was taken away meanwhile: LazyWhale says why.
  if (!req.params.name.startsWith('added__')) return await run(req, extra) as CallToolResult;
  try { return await call<CallToolResult>('/api/mcp/added-call', { name: req.params.name, args: req.params.arguments ?? {} }, 200_000); } catch (e) { return fail(e); }
});
// The session ends this program by closing its input; the wait below would keep it alive.
for (const e of ['end', 'close'] as const) process.stdin.on(e, () => process.exit(0));
await server.connect(new StdioServerTransport());
// LazyWhale answers when the tools changed, or after 25 seconds. It may be away for a while (an update).
for (;;) {
  const was = added.stamp;
  try { await ask(60_000); } catch { await new Promise((r) => setTimeout(r, 5000)); continue; }
  if (added.stamp !== was) await server.server.sendToolListChanged().catch(() => undefined);
}
