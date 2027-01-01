import { L } from '../i18n.ts';
import { config } from '../config.ts';
import { db } from '../db.ts';
import { addRule } from '../gate.ts';
import { classifyLegacy } from '../gateLegacy.ts';
import { PREFIX } from './addedTools.ts';
import { classifyCall } from './classify.ts';

/*
 * Tasks that may send nothing (`tasks.no_outward` holds the reason): the gate refuses each of their outward writes,
 * and a card for one, with that reason. A plugin asks for it when it makes the task (an automation's dry run). It lives
 * in the core and reads the task's own row, so it holds with the plugin stopped, crashed or removed.
 */
const PROPOSES = /^mcp__lazywhale__propose_(action|plan)$/;

export function noOutward(task: string | null, tool: string, input: Record<string, unknown>, classify: (tool: string, input: Record<string, unknown>) => string): string | null {
  if (!task) return null;
  try {
    const why = (db.prepare('SELECT no_outward FROM tasks WHERE id = ?').get(task) as { no_outward: string | null } | undefined)?.no_outward;
    if (!why) return null;
    return !PROPOSES.test(tool) && !tool.startsWith(PREFIX) && classify(tool, input) === 'allow' ? null : why;
  } catch (e) {
    // A rule that throws refuses nothing (gate.ts), so what cannot be judged is refused here.
    return L(`LazyWhale 无法确认这一步是否会对外发送，已先拦下：${(e as Error).message}`, `LazyWhale could not tell whether this step sends something, so it is refused: ${(e as Error).message}`);
  }
}

addRule('task.no-outward', ({ tool, input, cwd, task }) => noOutward(task, tool, input, (t, i) => (config.gate.classifier === 'adapters' ? classifyCall : classifyLegacy)(t, i, cwd).decision));
