import type { GateCall, Json } from '@lazywhale/plugin-sdk';
import { obj, type Obj } from './rpc.ts';

/*
 * What Codex asks, as the steps LazyWhale's gate knows. Null for anything not understood whole: that is refused.
 */

/** The words of a shell command that uses plain text and quotes only; null when the shell would work anything out. */
export function words(s: string): string[] | null {
  const out: string[] = [];
  let cur: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (/\s/.test(c)) { if (cur !== null) out.push(cur); cur = null; continue; }
    cur ??= '';
    if (c === "'") {
      const e = s.indexOf("'", i + 1);
      if (e < 0) return null;
      cur += s.slice(i + 1, e); i = e;
    } else if (c === '"') {
      for (i++; s[i] !== '"'; i++) {
        if (i >= s.length || s[i] === '$' || s[i] === '`') return null;
        if (s[i] === '\\' && i + 1 < s.length && '$`"\\\n'.includes(s[i + 1]!)) { i++; if (s[i] === '\n') continue; }
        cur += s[i];
      }
    } else if (c === '\\') {
      if (++i >= s.length) return null;
      if (s[i] !== '\n') cur += s[i];
    } else if (/[$`;&|<>()*?[\]{}~#!]/.test(c)) return null;
    else cur += c;
  }
  if (cur !== null) out.push(cur);
  return out;
}

/** Codex runs a command as `/bin/zsh -lc '<command>'`: the card shows the command itself. */
export function plain(command: string): string {
  const w = words(command);
  return w?.length === 3 && /^(\/usr)?\/bin\/(zsh|bash|sh)$/.test(w[0]!) && (w[1] === '-lc' || w[1] === '-c') ? w[2]! : command;
}

export function commandStep(p: Obj): GateCall | null {
  // A step that wants more than to run (a host to open, wider rights) is not one the gate can read.
  if (typeof p.command !== 'string' || p.networkApprovalContext || p.additionalPermissions) return null;
  if (p.kind === 'writeStdin') {
    const w = words(p.command);
    return w?.length === 4 && w[0] === 'write_stdin' && w[1] === '--session-id' ? { kind: 'input', text: w[3]! } : null;
  }
  if (p.kind !== undefined && p.kind !== 'command') return null;
  return { kind: 'command', command: plain(p.command), ...(typeof p.cwd === 'string' ? { cwd: p.cwd } : {}) };
}

/** `changes` of a fileChange item. */
export function filesStep(changes: unknown): GateCall | null {
  if (!Array.isArray(changes) || !changes.length) return null;
  const out: Extract<GateCall, { kind: 'files' }>['changes'] = [];
  for (const c of changes.map(obj)) {
    const { path, diff } = c, kind = obj(c.kind), op = kind.type;
    if (typeof path !== 'string' || typeof diff !== 'string' || (op !== 'add' && op !== 'update' && op !== 'delete')) return null;
    if (kind.move_path != null && typeof kind.move_path !== 'string') return null;
    // An update's diff also has the lines around it and the ones taken out; only what is added is written.
    const text = op === 'add' ? diff : op === 'delete' ? '' : diff.split('\n').filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n');
    out.push({ path, op, text, ...(kind.move_path ? { moveTo: kind.move_path as string } : {}) });
  }
  return { kind: 'files', changes: out };
}

export function toolStep(p: Obj): GateCall | null {
  const m = obj(p._meta);
  if (m.codex_approval_kind !== 'mcp_tool_call' || typeof p.serverName !== 'string' || typeof m.tool_name !== 'string') return null;
  if (m.tool_params != null && (typeof m.tool_params !== 'object' || Array.isArray(m.tool_params))) return null;
  return { kind: 'tool', server: p.serverName, tool: m.tool_name, input: obj(m.tool_params) as { [k: string]: Json } };
}
