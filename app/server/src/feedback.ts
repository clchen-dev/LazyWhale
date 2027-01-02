import { existsSync, readFileSync } from 'node:fs';
import { arch, cpus } from 'node:os';
import { join } from 'node:path';
import { DEV_TAG, type FeedbackHow } from '@ws/shared';
import { config, ME } from './config.ts';
import { db } from './db.ts';
import { run } from './sh.ts';
import { tr, LANG } from './i18n.ts';
import { addChat, dropRelay, finishChat, setRelay, tagChat } from './taskChat.ts';
import { createTask, getTask, isStarting, sendToTask } from './tasks.ts';
import { projectsDir } from './projects.ts';
import { getUpdate } from './update.ts';
import { executorNow } from './core/inUse.ts';

/*
 * Requests and feedback about LazyWhale itself (the user, 2027-01-01). Said on the page Requests & feedback
 * (plugins/feedback) or to the main chat, which works with the plugin off as well. Everything goes to ONE task, the one
 * with the tag DEV_TAG, whatever it is about: two sessions changing LazyWhale at once would overwrite each other, and a
 * restart by one would cut the other off. That task is used again for as long as it can be (running, asleep, done,
 * cleaned up); a new one is made only when there is none.
 */

/** The one task for work on LazyWhale: an open one first, else the one cleaned up last. A tag set by hand counts. */
export function devTask(): { id: string; state: string } | undefined {
  return db.prepare(`SELECT id, state FROM tasks WHERE COALESCE(observing, 0) = 0 AND EXISTS (SELECT 1 FROM json_each(tasks.tags) WHERE value = ?)
    ORDER BY state = 'archived', state = 'dropped', n DESC LIMIT 1`).get(DEV_TAG) as { id: string; state: string } | undefined;
}

/** Where the source of this LazyWhale is, when it is known: this folder, or the one it was copied from (scripts/stable.sh). */
export function sourceFolder(): string | null {
  if (existsSync(join(config.root, '.git'))) return config.root;
  try { const from = readFileSync(join(config.root, 'SOURCE'), 'utf8').trim(); return from && existsSync(from) ? from : null; } catch { return null; }
}
function installed(): string {
  const from = sourceFolder();
  return !from ? 'the Mac app, or another copy without its source' : from === config.root ? 'a Git checkout' : `a copy made from ${from} with scripts/stable.sh`;
}

/** What a developer asks first. Nothing of the user's own work is in it. */
async function facts(): Promise<string> {
  const mac = (await run('sw_vers', ['-productVersion'], { timeoutMs: 5000 }).catch(() => null))?.stdout.trim();
  const u = getUpdate();
  return [
    `- LazyWhale: version ${u.version || 'unknown'}${u.branch ? ` on branch ${u.branch}` : ''}, runs from ${config.root} (${installed()}), port ${config.port}`,
    `- macOS ${mac || 'unknown'}, ${arch()}, ${cpus()[0]?.model ?? 'unknown chip'}, Node ${process.version}`,
    `- Page language ${LANG()}; new tasks run on ${executorNow()}`,
    `- Logs: ${join(config.dataDir, 'logs')}/<day>.jsonl (one JSON object a line: LazyWhale's modules and the plugins, 7 days); what the server printed: ~/Library/Logs/lazywhale.log, ${join(config.dataDir, 'dev.log')}, ~/.local/share/lazywhale-mac/server.log and app.log, whichever exist`,
  ].join('\n');
}

const HOW: Record<FeedbackHow, () => string> = {
  local: () => 'Change it on this Mac only. Nothing goes to GitHub.',
  official: () => `Ask LazyWhale's developers for it: one issue on ${config.feedback.repo}. Do not change LazyWhale on this Mac.`,
  both: () => `Both: change it on this Mac first, then ask LazyWhale's developers for it with an issue on ${config.feedback.repo} that says what you changed and how it went.`,
};

/** How that task works. In its first message; and with each request when the task was made for something else and tagged by hand. */
export const feedbackRules = () => `How you work on LazyWhale:
1. This task takes every request about LazyWhale, now and later. One at a time, in the order they came: finish one (live and checked, or filed) before you start the next. Never start a second session, agent or task that changes LazyWhale.
2. Each request says how it is to be handled. If what is wanted is unclear, ask_user once with your best reading; otherwise start.

Changing it on this Mac:
3. The source folder, called S here: ${sourceFolder() ?? `${join(projectsDir(), 'LazyWhale')}. When it is not there, clone https://github.com/${config.feedback.repo}.git into it`}. Read S/AGENTS.md when there is one and S/docs/ARCHITECTURE.md first. npm runs in S/app when that folder exists, else in S; install with npm install --include=dev.
4. Git: when \`git --version\` fails, run \`xcode-select --install\`: macOS opens its own window, so tell ${ME} to press Install there, and go on when it is done. When S is not a Git repository, run git init in it and commit everything as it is. What is uncommitted in S is somebody's work: look at it, and keep it in a commit of its own before you add yours.
5. The branch is local-development, this Mac's own. Make it from what S has now if it does not exist, and keep S on it. Never push it and never commit to another branch of S.
6. Work in a worktree inside your task folder, on a branch of its own for each request (change/<short name>) cut from local-development. Make the change with a test that shows it works, run the typecheck and the tests it touches, and look at the page on a throwaway copy with its own data folder and port (docs/ARCHITECTURE.md), never on ${ME}'s own data.
7. When it works: commit, go to S, \`git merge --ff-only change/<short name>\`, and remove the worktree.
8. Put it live only after the checks passed, and say so first: the page is away for a few seconds. LazyWhale running from S: S/scripts/redeploy.sh. A copy made with S/scripts/stable.sh: \`S/scripts/stable.sh update\`. Both say whether it came up. The Mac app: run npm run build in S, then ask ${ME} with ask_user to choose S in the app's menu, Version → My Own Folder…; after that first time, quitting the app and opening it again is enough.
9. A newer official version: when ${ME} asks for it, fetch and merge origin/main into local-development. Keep the local changes, and ask when both changed the same thing.

Asking LazyWhale's developers:
10. Look for an issue that already says it (gh issue list -R ${config.feedback.repo} --state all --search "..."). When there is one, draft a comment on it with what is new instead of a second issue.
11. Otherwise one issue per problem or wish, in English, written so that someone who was not there can find the cause. Something broken (label bug), with the headings What happened / What you expected / Steps to see it / Evidence / Logs / Version and system. A wish (label enhancement), with the headings What you want to do / What is in the way today / What would help / Version and system. Evidence is what you checked yourself: the error's text, the log lines around it (at most 40), the file and line when you found the cause. Leave out a heading you have nothing for; never fill one with a guess.
12. The repository is public. Take out names of people and companies, tickets, addresses, tokens, and the home folder (write ~). Do not upload ${ME}'s pictures: say what they show, and tell ${ME} they can drag them into the issue.
13. File it with gh issue create -R ${config.feedback.repo} and --title, --label and --body-file, through propose_action (class code.issue) with the whole text. When gh is missing or not signed in, give ${ME} a link that opens the form filled in instead: https://github.com/${config.feedback.repo}/issues/new?title=...&body=... (URL-encoded).

After each request: report_done with what changed or the issue's link, and how you checked it. This task stays the one for LazyWhale: the next request opens it again.`;

/** One request, as its session reads it. */
async function requestText(text: string, how: FeedbackHow): Promise<string> {
  return `${ME} has a request or feedback about LazyWhale itself.

How to handle it: ${HOW[how]()}

Their words:
<<<
${text}
>>>

This Mac:
${await facts()}`;
}

let last: Promise<unknown> = Promise.resolve();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Gives a request to the one task, and returns it. One after the other, so two at once do not make two tasks. */
export function giveFeedback(text: string, how: FeedbackHow, scope: string | null = null): Promise<{ id: string; made: boolean }> {
  const mine = last.then(async () => {
    const words = await requestText(text, how);
    const t = devTask();
    if (t) {
      // It was made, or is being brought back, a moment ago: it takes this one when its session is there.
      for (let i = 0; i < 180 && isStarting(t.id); i++) await wait(1000);
      const own = getTask(t.id)?.template === 'feedback';
      setRelay(t.id, text, scope);
      try { await sendToTask(t.id, own ? words : `${words}\n\n${feedbackRules()}`, { viaChat: true }); return { id: t.id, made: false }; } catch (e) {
        dropRelay(t.id);
        // Cleaned up and not to be brought back: a new one takes over. Anything else is said, not worked around with a second task.
        if (getTask(t.id)?.state !== 'archived') throw e;
      }
    }
    const { task } = await createTask({ title: tr('feedback.taskTitle'), goal: words, template: 'feedback', tags: [DEV_TAG] });
    return { id: task.id, made: true };
  });
  last = mine.catch(() => undefined);
  return mine;
}

/** What LazyWhale answers in the chat. `said`: the user chose how; otherwise the other way is named too. */
const answer = (id: string, made: boolean, how: FeedbackHow, said: boolean) => [
  made ? tr('feedback.iOpenedTask', { id }) : tr('feedback.iGaveItTo', { id }),
  how === 'local' ? tr('feedback.itChangesThisMac') : how === 'official' ? tr('feedback.itDraftsAnIssue') : tr('feedback.itChangesThisMacFirst'),
  said ? '' : tr('feedback.sayOfficialToo'),
].filter(Boolean).join(tr('dispatcher.text'));

/** Hands it on and answers in the chat line that waits for it. */
export async function answerFeedback(text: string, how: FeedbackHow | undefined, o: { scope: string | null; youId: number; pendingId: number }) {
  const { id, made } = await giveFeedback(text, how ?? 'local', o.scope);
  tagChat(o.youId, id);
  finishChat(o.pendingId, answer(id, made, how ?? 'local', !!how), { task: id });
}

/** From the page: it stands in the main chat as your message, and is answered there. No model call. */
export function sendFeedback(text: string, how: FeedbackHow): Promise<void> {
  const youId = addChat('you', text), pendingId = addChat('lazywhale', '…', { pending: true });
  return answerFeedback(text, how, { scope: null, youId, pendingId })
    .catch((e) => finishChat(pendingId, tr('dispatcher.somethingWentWrong', { message: (e as Error).message })));
}
