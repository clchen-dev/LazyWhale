import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { GateCall } from '@lazywhale/plugin-sdk';
import { list, obj, type Obj } from './acp.ts';
import { OWN } from './settings.ts';

/*
 * What OpenCode asks, as the steps LazyWhale's gate knows. Null for anything not understood whole: that is refused.
 */

const text = (v: unknown): v is string => typeof v === 'string';
/** The full path OpenCode gives ends with the one the model wrote, however that was written (`./a`, `../b/a`). */
const sameFile = (full: string, said: string) => full.startsWith('/') && full.split('/').pop() === said.split('/').pop();

/** Where a path really leads, whether or not its end is there. */
function real(p: string): string {
  try { return realpathSync(p); } catch { const up = dirname(p); return up === p ? p : join(real(up), basename(p)); }
}
/** `p` is in the folder, or the folder is in `p`: reading or searching it could reach what is in there. */
export function touches(p: string, folder: string, cwd: string): boolean {
  const a = `${real(resolve(cwd, p))}${sep}`.replace(/\/+$/, '/').toLowerCase(), b = `${real(folder)}${sep}`.toLowerCase();
  return a.startsWith(b) || b.startsWith(a);
}
/**
 * The same step on the user's account: `home` holds their sign-in, so nothing that touches it is let through, and it has
 * no shell of its own.
 */
export function accountStepOf(t: Obj, cwd: string, home: string): GateCall | null {
  const call = stepOf(t), pattern = obj(t.rawInput).pattern;
  if (!call || call.kind === 'command') return null;
  // A listing that goes up again, or starts somewhere else, says so only in its pattern.
  if (t.name === 'glob' && (!text(pattern) || !pattern || /^[/~]|(^|[/{,])\.\.([/},]|$)|[{,]\//.test(pattern))) return null;
  const paths = call.kind === 'read' ? [call.path] : call.kind === 'files' ? call.changes.map((c) => c.path) : null;
  return paths && !paths.some((p) => touches(p, home, cwd)) ? call : null;
}

/** `t` is the toolCall of a session/request_permission. */
export function stepOf(t: Obj): GateCall | null {
  const i = obj(t.rawInput);
  switch (t.name) {
    case 'read': return text(i.path) && i.path ? { kind: 'read', path: i.path } : null;
    case 'glob': case 'grep': return i.path === undefined ? { kind: 'read', path: '.' } : text(i.path) ? { kind: 'read', path: i.path || '.' } : null;
    case 'shell': return text(i.command) && (i.cwd === undefined || text(i.cwd)) ? { kind: 'command', command: i.command, ...(text(i.cwd) && i.cwd ? { cwd: i.cwd } : {}) } : null;
    case 'edit': case 'write': {
      // The whole change as OpenCode shows it: one file, and the one the input names.
      const d = list(t.content).filter((c) => c.type === 'diff'), one = d[0], put = t.name === 'edit' ? i.newString : i.content;
      if (d.length !== 1 || !one || !text(one.path) || !text(put) || !text(i.path) || !sameFile(one.path, i.path)) return null;
      return { kind: 'files', changes: [{ path: one.path, op: one.oldText == null ? 'add' : 'update', text: put }] };
    }
    default: return null;
  }
}

/** One line for the conversation: what a tool is about to do. */
export function lineOf(name: string, input: Obj): string {
  const own = name.startsWith(`${OWN}_`) ? name.slice(OWN.length + 1) : null;
  if (own) return text(input.command) ? input.command : `${OWN}.${own}`;
  if (name === 'shell') return String(input.command ?? '');
  return [name, input.pattern, input.path].filter(text).join(' ');
}
export const textOf = (content: unknown): string => list(content).map((c) => (c.type === 'content' ? obj(c.content).text : null)).filter(text).join('\n');
