import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { GateCall } from '@lazywhale/plugin-sdk';
import { obj, type Obj } from './acp.ts';
import { OWN } from './settings.ts';

/*
 * What Grok asks, as the steps LazyWhale's gate knows. Null for anything not understood whole: that is refused.
 */

const text = (v: unknown): v is string => typeof v === 'string';
const full = (v: unknown): v is string => text(v) && v !== '';
/** Where a path really leads, whether or not its end is there. */
function real(p: string): string {
  try { return realpathSync(p); } catch { const up = dirname(p); return up === p ? p : join(real(up), basename(p)); }
}
/** `p` is in the folder, or the folder is in `p`: reading or searching it could reach what is in there. */
export function touches(p: string, folder: string, cwd: string): boolean {
  const a = `${real(resolve(cwd, p))}${sep}`.replace(/\/+$/, '/').toLowerCase(), b = `${real(folder)}${sep}`.toLowerCase();
  return a.startsWith(b) || b.startsWith(a);
}
/** The folder a listing starts in: what comes before its first wildcard. Null when it goes up again after that. */
function startOf(pattern: string): string | null {
  const i = pattern.search(/[*?[{]/);
  if (i < 0) return pattern;
  return pattern.slice(i).includes('..') ? null : pattern.slice(0, pattern.lastIndexOf('/', i) + 1) || '.';
}

/**
 * `t` is the toolCall of a session/request_permission, `told` what was told of the same call just before: for a listing
 * and a search only that says where. `own`: a tool of LazyWhale's, or one that touches nothing; those are not asked about here.
 */
export function stepOf(t: Obj, told: Obj, cwd: string, home: string): GateCall | 'own' | null {
  const i = { ...obj(t.rawInput) }, before = obj(told.rawInput), kind = text(before.variant) ? before.variant : i.variant;
  const at = (p: string, call: GateCall) => (touches(p, home, cwd) ? null : call);
  const read = (p: string) => at(p, { kind: 'read', path: p });
  if (t.kind === 'delete') { const p = i.file_path ?? i.path; return full(p) && (i.variant === undefined) ? at(p, { kind: 'files', changes: [{ path: p, op: 'delete', text: '' }] }) : null; }
  switch (kind) {
    case 'MCPTool': return i.variant === kind && text(i.tool_name) && new RegExp(`^${OWN}__[a-zA-Z0-9_]+$`).test(i.tool_name) ? 'own' : null;
    case 'SearchTool': case 'TodoWrite': return 'own';
    case 'ListDir': { const p = full(before.target_directory) ? startOf(before.target_directory) : null; return p ? read(p) : null; }
    case 'Grep': return before.path == null ? read('.') : full(before.path) ? read(before.path) : null;
    case 'ReadFile': return i.variant === kind && full(i.target_file) ? read(i.target_file) : null;
    case 'Write': return i.variant === kind && full(i.file_path) && text(i.content) ? at(i.file_path, { kind: 'files', changes: [{ path: i.file_path, op: 'add', text: i.content }] }) : null;
    case 'SearchReplace': return i.variant === kind && full(i.file_path) && text(i.new_string) ? at(i.file_path, { kind: 'files', changes: [{ path: i.file_path, op: 'update', text: i.new_string }] }) : null;
    default: return null;
  }
}

/** One line for the conversation: what a tool is about to do. Nothing for what only Grok itself cares about. */
export function lineOf(input: Obj): string {
  const v = String(input.variant ?? '');
  if (v === 'SearchTool' || v === 'TodoWrite') return '';
  if (v === 'MCPTool') { const c = obj(input.tool_input).command, n = String(input.tool_name); return text(c) ? c : n.replace(`${OWN}__`, `${OWN}.`); }
  const name: Record<string, string> = { ReadFile: 'read', ListDir: 'list', Grep: 'grep', Write: 'write', SearchReplace: 'edit' };
  return [v ? name[v] ?? v : 'delete', input.pattern, input.target_file ?? input.target_directory ?? input.file_path ?? input.path].filter(full).join(' ');
}
