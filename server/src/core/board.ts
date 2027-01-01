/*
 * Which tasks the dispatcher is shown when it places new messages.
 *
 * The list has a cap, and what falls outside it does not exist for the model: on 2026-11-24 the 40 highest task numbers
 * were shown, M-318 was the 54th of 97 live tasks, and a follow-up on its ticket became a second task (M-455) "because
 * the original task is no longer on the board". So the tasks the messages name (by task id or by ticket) are always
 * in, and the rest of the room goes to the tasks that moved last, not to the ones made last.
 */

/** Ticket keys in text ("INC-146725"), without the look-alikes ("UTF-8", "SHA-256"). */
export const ticketsIn = (text: string) => new Set([...text.matchAll(/\b([A-Z][A-Z0-9]+-\d+)\b/g)].map((m) => m[1]!).filter((k) => !/^(UTF|ISO|SHA|AES|RFC|HTTP|TLS)-/.test(k)));

/** The heading over what LazyWhale read around a message when it arrived (plugins/watchers goalFor). */
export const AROUND = 'What LazyWhale read around it when it arrived';
/**
 * A task's goal without that block: those lines are other conversations of the same people (earlier DMs, the messages
 * before it in a channel, their tickets), not what the task is about. Signal routing (taskFor, the classifier's route
 * check) and the dispatcher's board read a goal through this. On 11-29 a review of PID-396 took six requests of
 * OPS-24249; on 12-14 GitHub mentions on [BUG-23519] PRs went to a task on WEB-15521 that named BUG-23519 only
 * in that block. The block is the heading and its "- " lines; what was added to the goal after it (a follow-up merged
 * into the task, your words when it started) is the task's own and stays.
 */
export function ownGoal(goal: string): string {
  const at = goal.indexOf(`\n\n${AROUND}`);
  if (at < 0) return goal;
  const lines = goal.slice(at + 2).split('\n');
  let i = 1;
  while (i < lines.length && lines[i]!.startsWith('- ')) i++;
  const after = lines.slice(i).join('\n');
  return after.trim() ? `${goal.slice(0, at)}\n${after}` : goal.slice(0, at);
}

export const BOARD_CAP = 60;

interface Listed { id: string; title: string; goal: string; sourceKey: string | null; updatedAt: string }

/** `said`: the messages being placed and what was read around them. Named tasks first, then by last change. */
export function pickBoard<T extends Listed>(tasks: T[], said: string, cap = BOARD_CAP): T[] {
  const ids = new Set([...said.matchAll(/(?:\bM-|任务\s*#?|\btask\s+#?)(\d+)\b/gi)].map((m) => `M-${m[1]}`));
  const tickets = ticketsIn(said);
  const names = (t: T) => ids.has(t.id) || [...ticketsIn(`${t.title} ${t.sourceKey ?? ''} ${ownGoal(t.goal).slice(0, 1500)}`)].some((k) => tickets.has(k));
  const recent = (a: T, b: T) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);
  const named = tasks.filter(names).sort(recent).slice(0, cap);
  const rest = tasks.filter((t) => !named.includes(t)).sort(recent).slice(0, Math.max(0, cap - named.length));
  return [...named, ...rest];
}
