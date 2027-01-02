import { tr } from '../i18n.ts';
import { db } from '../db.ts';
import { addRule, sendsOut } from '../gate.ts';
import { PREFIX } from './addedTools.ts';

/*
 * Tasks that may send nothing (`tasks.no_outward` holds the reason): the gate refuses each of their outward writes,
 * and a card for one, with that reason. An outward write is anything the gate would hold or look at twice, and what it
 * otherwise lets through that still leaves this Mac (a Slack draft, a POST to a local server). A plugin asks for it when it makes the task (an automation's dry run). It lives
 * in the core and reads the task's own row, so it holds with the plugin stopped, crashed or removed.
 */
const PROPOSES = /^mcp__lazywhale__propose_(action|plan)$/;

export function noOutward(task: string | null, tool: string, input: Record<string, unknown>, sends: (tool: string, input: Record<string, unknown>) => string | null): string | null {
  if (!task) return null;
  try {
    const why = (db.prepare('SELECT no_outward FROM tasks WHERE id = ?').get(task) as { no_outward: string | null } | undefined)?.no_outward;
    if (!why) return null;
    return !PROPOSES.test(tool) && !tool.startsWith(PREFIX) && sends(tool, input) === null ? null : why;
  } catch (e) {
    // A rule that throws refuses nothing (gate.ts), so what cannot be judged is refused here.
    return tr('noOutward.lazywhaleCouldNotTell', { message: (e as Error).message });
  }
}

addRule('task.no-outward', ({ tool, input, cwd, task }) => noOutward(task, tool, input, (t, i) => sendsOut(t, i, cwd)));
