import type { CronView } from '@ws/shared';
import { scheduleWords, whenWords } from '@ws/shared';
import { ME } from './config.ts';
import { callPlugin, extensionStatus } from './core/extensions.ts';
import { tr } from './i18n.ts';
import { finishChat, tagChat } from './taskChat.ts';
import { keepImages } from './uploads.ts';

/*
 * An automation said to LazyWhale (the user, 2027-01-01), on the Automations tab or in any chat: LazyWhale works out
 * what is meant, asks in the chat for what it cannot do without, and only then makes it, as a draft that is tried once.
 * The user turns it on. What they said so far is kept here word for word while a question is open, so that an answer
 * ("at eight") is read together with what it answers.
 */

const CRON = 'lazywhale.cron';
const OPEN_MS = 24 * 3600_000;
interface Open { said: string; asked: string; id: string | null; at: number }
/** The question that is open, one for each place you talk in. */
const open = new Map<string, Open>();
const openIn = (scope: string | null) => { const o = open.get(scope ?? ''); return o && Date.now() - o.at < OPEN_MS ? o : null; };

export const automationsOn = () => extensionStatus().some((p) => p.id === CRON && ['running', 'idle', 'starting'].includes(p.state));

/** What the one who decides about a chat message has to know: the automations there are, and the open question. */
export async function automationContext(scope: string | null): Promise<string> {
  if (!automationsOn()) return '';
  const jobs = await (callPlugin(CRON, 'command', 'view', {}) as Promise<CronView>).then((v) => v.jobs).catch(() => []);
  const o = openIn(scope);
  return `\nAutomations (work LazyWhale starts on a schedule):\n${jobs.map((j) => `${j.id} [${j.state}] ${j.name} (${j.schedule})`).join('\n') || '(none)'}
${o ? `\nYou asked ${ME} about an automation and wait for the answer. They had said: ${o.said.slice(0, 1500)}\nYou asked: ${o.asked}\n` : ''}`;
}

/** What the plugin made of the words: a question, or the automation. */
type Said = { ask: string } | {
  ask?: undefined; id: string; name: string; schedule: string; goal: string; note: string; state: 'draft' | 'on' | 'paused'; nextAt: string | null;
  made: boolean; /** The trial run's task. */ task: string | null; problem: string | null;
};

/** `id`: an automation they want changed. `answers`: these words answer the open question. Answers in the waiting chat line. */
export async function answerAutomation(text: string, o: { scope: string | null; youId: number; pendingId: number; id?: string | null; answers?: boolean; whole?: string }) {
  const key = o.scope ?? '', before = o.answers ? openIn(o.scope) : null;
  // After a restart the question is only in the chat: then what was said comes as the one who decided put it together.
  const said = before ? `${before.said}\n(You asked: ${before.asked})\n${text}` : o.answers && o.whole?.trim() ? keepImages(o.whole.trim(), text) : text;
  const id = before ? before.id : o.id || null;
  const r = await callPlugin(CRON, 'command', 'said', { text: said, id }) as Said;
  if (r.ask !== undefined) {
    open.set(key, { said, asked: r.ask, id, at: Date.now() });
    finishChat(o.pendingId, r.ask);
    return;
  }
  open.delete(key);
  if (r.task) tagChat(o.youId, r.task);
  const next = r.task ? tr('automation.iTryItOnce', { id: r.id })
    : r.problem ? tr('automation.theTrialDidNot', { problem: r.problem })
      : r.state === 'on' ? tr('automation.nextTimeIs', { when: whenWords(r.nextAt, tr) }) : r.state === 'paused' ? tr('automation.itIsPaused') : tr('automation.itIsADraft');
  finishChat(o.pendingId, [r.made ? tr('automation.iNotedIt') : tr('automation.iChangedIt'), `**${r.name}** · ${scheduleWords(r.schedule, tr)}`, r.goal, r.note, next].filter(Boolean).join('\n\n'), { task: r.task });
}
