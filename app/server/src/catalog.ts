import { parse } from 'yaml';
import { execFileSync } from 'node:child_process';
import { ACTIONS, ceilingOf, classOf, isClass, refusal } from './core/actions.ts';
import { tokens } from './core/gateHarden.ts';
import { SUBSTITUTION, simpleCommands } from './core/shellParts.ts';

/*
 * The action catalog: every outward write as a named action with typed parameters,
 * defined in the workspace repo (`.claude/actions/*.yaml`) and shared by every tool that runs agents there.
 *
 * This file reads it and answers one question for a held call: which catalog action is it, with which parameters?
 * A call that is none of them is a custom action. In this step the answer is only kept on the action (kind, params)
 * and shown: nothing about what is held or approved changes.
 *
 * Trust (the catalog will later say what may run without a click, so where it comes from matters):
 * - It is read from a merged ref of the workspace repo (`gate.catalogRef`, default `workspace.base`) with `git show`,
 *   never from a working copy: a session editing the files in its worktree changes nothing.
 * - A definition LazyWhale does not fully understand is not loaded (unknown key, type, class or version), so its calls
 *   stay custom actions. One that names a refused class, or whose command template runs anything but gh or git, is
 *   not loaded. `step` on an action that writes text or attests is not loaded.
 * - A class whose ceiling is L0 never has a grant, whatever the file says.
 */

export type Grant = 'none' | 'step' | 'named';
export interface Effects { text: boolean; notifies: boolean; attests: boolean; reversible: boolean }
interface Recognizer {
  shell?: string[]; connector?: string; args?: string[]; require?: string[]; forbid?: string[]; switches?: string[];
  values?: Record<string, string>; target?: string; json?: Record<string, string[]>; payload?: string;
  fields?: 'plain' | 'attest' | 'text'; when?: Record<string, string>; unless?: Record<string, string>;
}
export interface ActionDef {
  id: string; title: string; titleZh: string | null; cls: string; params: Record<string, { type: string; optional: boolean }>;
  object: string; effects: Effects; grant: Grant; run: { cmd?: string[]; connector?: string }; recognize: Recognizer[]; file: string;
}
export interface FlowDef { id: string; title: string; titleZh: string | null; main: string; steps: { action: string; toward?: string; when?: string }[]; requires: unknown[] }
export interface Catalog {
  /** The commit the files were read at; null when there is no catalog. */
  commit: string | null; ref: string;
  actions: ActionDef[]; flows: FlowDef[]; fields: Record<string, { name: string; kind: string }>;
  /** Definitions that were not loaded, and why. */
  rejected: { file: string; id: string; why: string }[];
  /** Why nothing could be read (no repo, no such folder at the ref); null when it was. */
  problem: string | null;
}

const VERSION = 1;
const DIR = '.claude/actions';
const TYPES = new Set(['ticket_key', 'repo', 'pr_number', 'branch', 'id', 'user', 'channel', 'thread', 'text', 'file', 'json', 'fields']);
const SHAPE: Record<string, RegExp> = {
  ticket_key: /^[A-Z][A-Z0-9]{1,9}-\d{1,7}$/, repo: /^[\w.-]+\/[\w.-]+$/, pr_number: /^\d{1,7}$/, branch: /^[\w./-]{1,200}$/,
  id: /^[\w.:-]{1,80}$/, channel: /^[A-Z0-9]{6,20}$/, thread: /^\d{6,}\.\d+$/,
};
const FIELD_KINDS = new Set(['option', 'user', 'number', 'date', 'attest', 'text']);
/** Programs a command template may run (LazyWhale runs it without a shell). */
const PROGRAMS = new Set(['gh', 'git']);
const ACTION_KEYS = new Set(['id', 'title', 'title_zh', 'class', 'params', 'object', 'effects', 'grant', 'run', 'recognize']);
const REC_KEYS = new Set(['shell', 'connector', 'args', 'require', 'forbid', 'switches', 'values', 'target', 'json', 'payload', 'fields', 'when', 'unless']);
const EFFECT_KEYS = ['text', 'notifies', 'attests', 'reversible'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const strMap = (v: unknown): v is Record<string, string> => isObj(v) && Object.values(v).every((x) => typeof x === 'string');
const regexOk = (s: string) => { try { new RegExp(s); return true; } catch { return false; } };

/** One action as written in a file, checked. A string is why it is not loaded. */
function readAction(raw: unknown, file: string): ActionDef | string {
  if (!isObj(raw)) return 'not a mapping';
  const extra = Object.keys(raw).filter((k) => !ACTION_KEYS.has(k));
  if (extra.length) return `unknown key: ${extra.join(', ')}`;
  const id = raw.id;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(id)) return 'id must look like system.what';
  if (typeof raw.title !== 'string' || !raw.title.trim()) return 'no title';
  if (typeof raw.class !== 'string' || !isClass(raw.class)) return `unknown class: ${String(raw.class)}`;
  if (refusal(raw.class) || (ACTIONS[raw.class] as { group: string }).group === 'policy') return `class ${raw.class} is a hard rule of LazyWhale`;
  if (!strMap(raw.params ?? {})) return 'params must map a name to a type';
  const params: ActionDef['params'] = {};
  for (const [k, t] of Object.entries((raw.params ?? {}) as Record<string, string>)) {
    if (!TYPES.has(t)) return `unknown parameter type: ${t}`;
    params[k.replace(/\?$/, '')] = { type: t, optional: k.endsWith('?') };
  }
  if (!isObj(raw.effects) || EFFECT_KEYS.some((k) => typeof (raw.effects as Record<string, unknown>)[k] !== 'boolean') || Object.keys(raw.effects).length !== EFFECT_KEYS.length) return 'effects needs text, notifies, attests, reversible (true or false)';
  const effects = raw.effects as unknown as Effects;
  if (raw.grant !== 'none' && raw.grant !== 'step' && raw.grant !== 'named') return 'grant must be none, step or named';
  if (raw.grant === 'step' && (effects.text || effects.attests)) return 'an action that writes text or attests cannot be a step';
  if (!isObj(raw.run)) return 'no run';
  const run = raw.run as { cmd?: unknown; connector?: unknown };
  if (Object.keys(raw.run).some((k) => k !== 'cmd' && k !== 'connector') || (run.cmd === undefined) === (run.connector === undefined)) return 'run is either cmd or connector';
  if (run.cmd !== undefined && (!strs(run.cmd) || !PROGRAMS.has(run.cmd[0] ?? ''))) return 'a command template runs gh or git only';
  if (run.connector !== undefined && typeof run.connector !== 'string') return 'run.connector must be a tool name';
  const recognize: Recognizer[] = [];
  for (const r of (raw.recognize ?? []) as unknown[]) {
    if (!isObj(r)) return 'a recognize rule is not a mapping';
    const bad = Object.keys(r).filter((k) => !REC_KEYS.has(k));
    if (bad.length) return `unknown key in recognize: ${bad.join(', ')}`;
    if ((r.shell === undefined) === (r.connector === undefined)) return 'a recognize rule is either shell or connector';
    if (r.shell !== undefined && (!strs(r.shell) || !r.shell.length)) return 'recognize.shell lists the program and its subcommands';
    if (r.connector !== undefined && typeof r.connector !== 'string') return 'recognize.connector must be a tool name';
    for (const k of ['args', 'require', 'forbid', 'switches'] as const) if (r[k] !== undefined && !strs(r[k])) return `recognize.${k} must be a list`;
    for (const k of ['values', 'when', 'unless'] as const) if (r[k] !== undefined && !strMap(r[k])) return `recognize.${k} must be a mapping`;
    for (const k of ['when', 'unless'] as const) if (Object.values((r[k] ?? {}) as Record<string, string>).some((x) => !regexOk(x))) return `recognize.${k} has a bad pattern`;
    if (r.target !== undefined && (typeof r.target !== 'string' || !regexOk(r.target))) return 'recognize.target has a bad pattern';
    if (r.json !== undefined && !(isObj(r.json) && Object.values(r.json).every(strs))) return 'recognize.json maps a parameter to paths';
    if (r.payload !== undefined && typeof r.payload !== 'string') return 'recognize.payload names a parameter';
    if (r.fields !== undefined && r.fields !== 'plain' && r.fields !== 'attest' && r.fields !== 'text') return 'recognize.fields is plain, attest or text';
    recognize.push(r as Recognizer);
  }
  return {
    id, title: raw.title, titleZh: typeof raw.title_zh === 'string' ? raw.title_zh : null, cls: raw.class, params,
    object: typeof raw.object === 'string' ? raw.object : '', effects,
    // A class that always waits for the user keeps doing so, whatever the file says.
    grant: ceilingOf(raw.class) === 'L0' ? 'none' : raw.grant,
    run: run as ActionDef['run'], recognize, file,
  };
}

/** Builds the catalog from file texts (name → YAML). Used by the loader and by tests. */
export function buildCatalog(files: Record<string, string>, commit: string | null = null, ref = ''): Catalog {
  const c: Catalog = { commit, ref, actions: [], flows: [], fields: {}, rejected: [], problem: null };
  const seen = new Set<string>();
  const rawFlows: { file: string; raw: unknown }[] = [];
  for (const file of Object.keys(files).sort()) {
    if (!/\.ya?ml$/.test(file)) continue;
    let doc: unknown;
    try { doc = parse(files[file]!); } catch (e) { c.rejected.push({ file, id: '*', why: `not valid YAML: ${(e as Error).message.split('\n')[0]}` }); continue; }
    if (!isObj(doc)) { c.rejected.push({ file, id: '*', why: 'not a mapping' }); continue; }
    if (doc.version !== VERSION) { c.rejected.push({ file, id: '*', why: `format version ${String(doc.version)} (this LazyWhale reads ${VERSION})` }); continue; }
    for (const raw of Array.isArray(doc.actions) ? doc.actions : []) {
      const a = readAction(raw, file);
      const id = isObj(raw) && typeof raw.id === 'string' ? raw.id : '?';
      if (typeof a === 'string') c.rejected.push({ file, id, why: a });
      else if (seen.has(a.id)) c.rejected.push({ file, id, why: 'defined twice' });
      else { seen.add(a.id); c.actions.push(a); }
    }
    if (isObj(doc.fields)) for (const [k, v] of Object.entries(doc.fields)) {
      if (isObj(v) && typeof v.kind === 'string' && FIELD_KINDS.has(v.kind)) c.fields[k] = { name: typeof v.name === 'string' ? v.name : k, kind: v.kind };
      else c.rejected.push({ file, id: k, why: 'a field needs a kind: option, user, number, date, attest or text' });
    }
    for (const raw of Array.isArray(doc.flows) ? doc.flows : []) rawFlows.push({ file, raw });
  }
  // Flows last: they name actions of any file.
  for (const { file, raw } of rawFlows) {
    const id = isObj(raw) && typeof raw.id === 'string' ? raw.id : '?';
    if (!isObj(raw) || typeof raw.main !== 'string' || !Array.isArray(raw.steps)) { c.rejected.push({ file, id, why: 'a flow needs main and steps' }); continue; }
    const main = c.actions.find((a) => a.id === raw.main);
    if (!main || main.grant !== 'named') { c.rejected.push({ file, id, why: `main ${raw.main} is not a loaded action with grant: named` }); continue; }
    const steps = (raw.steps as unknown[]).filter(isObj).map((s) => ({ action: String(s.action), ...(typeof s.toward === 'string' ? { toward: s.toward } : {}), ...(typeof s.when === 'string' ? { when: s.when } : {}) }));
    const bad = steps.find((s) => c.actions.find((a) => a.id === s.action)?.grant !== 'step');
    if (bad || steps.length !== raw.steps.length) { c.rejected.push({ file, id, why: `step ${bad?.action ?? '?'} is not a loaded action with grant: step` }); continue; }
    c.flows.push({ id, title: typeof raw.title === 'string' ? raw.title : id, titleZh: typeof raw.title_zh === 'string' ? raw.title_zh : null, main: raw.main, steps, requires: Array.isArray(raw.requires) ? raw.requires : [] });
  }
  return c;
}

// ---------- which action is this call ----------

/** What is known of a held call: the columns of its action row. */
export interface CallRow { tool: string; cls: string; target: string | null; payload: string | null; command: string | null }
export interface Resolved { kind: string; params: Record<string, unknown> }
export const CUSTOM = 'custom';

/** The one write command of a shell line, as words: after `cd <dir>` and git's -C / -c. Null when it is not one plain command. */
export function plainCommand(line: string): string[] | null {
  if (line.includes('\n') || /(^|[^\\])[`]/.test(line)) return null;
  const parts = simpleCommands(line).filter((p) => !/^cd\s+\S+$/.test(p.trim()));
  if (parts.length !== 1 || parts[0]!.includes(SUBSTITUTION)) return null;
  // A pipe, a redirect or a variable: not one plain command (2>&1 alone is harmless).
  const part = parts[0]!.replace(/\s+2>&1\s*$/, '');
  if (/[|<>]|\$[\w{(]/.test(part.replace(/'[^']*'/g, "''"))) return null;
  const t = tokens(part);
  if (!t.length || /^\w+=/.test(t[0]!)) return null;
  if (t[0] === 'git') { let i = 1; while ((t[i] === '-C' || t[i] === '-c') && i + 1 < t.length) i += 2; return ['git', ...t.slice(i)]; }
  return t;
}

function matchShell(r: Recognizer, words: string[]): Record<string, unknown> | null {
  const head = r.shell!;
  if (head.some((w, i) => words[i] !== w)) return null;
  const out: Record<string, unknown> = {};
  const seen = new Set<string>();
  const pos: string[] = [];
  for (let i = head.length; i < words.length; i++) {
    const w = words[i]!;
    if (!w.startsWith('-') || w === '-') { pos.push(w); continue; }
    const eq = w.startsWith('--') ? w.indexOf('=') : -1;
    const flag = eq > 0 ? w.slice(0, eq) : w;
    if (r.values && flag in r.values) {
      const v = eq > 0 ? w.slice(eq + 1) : words[++i];
      if (v === undefined) return null;
      out[r.values[flag]!] = v;
    } else if (r.switches?.includes(flag)) seen.add(flag);
    else return null;
  }
  if ((r.require ?? []).some((f) => !seen.has(f)) || (r.forbid ?? []).some((f) => seen.has(f))) return null;
  if (pos.length !== (r.args ?? []).length) return null;
  (r.args ?? []).forEach((name, i) => { out[name] = pos[i]; });
  return out;
}

const at = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), o);
const jsonOf = (s: string | null): unknown => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** A Jira edit's kind by its fields: text when any is text, attest when any attests, plain when all are plain; null when one is not listed. */
function fieldsKind(c: Catalog, payload: string | null): { kind: 'plain' | 'attest' | 'text'; fields: Record<string, unknown> } | null {
  const p = jsonOf(payload);
  const fields = isObj(p) ? (isObj(p.fields) ? p.fields : p) : null;
  if (!fields || !Object.keys(fields).length) return null;
  const kinds = Object.keys(fields).map((k) => c.fields[k]?.kind);
  if (kinds.some((k) => !k)) return null;
  return { kind: kinds.includes('text') ? 'text' : kinds.includes('attest') ? 'attest' : 'plain', fields };
}

function matchRule(c: Catalog, a: ActionDef, r: Recognizer, row: CallRow, words: string[] | null, connector: string | null): Record<string, unknown> | null {
  let out: Record<string, unknown>;
  if (r.shell) { if (!words) return null; const m = matchShell(r, words); if (!m) return null; out = m; }
  else { if (connector !== r.connector) return null; out = {}; }
  if (r.target) {
    const m = new RegExp(r.target).exec(row.target ?? '');
    if (!m) return null;
    for (const [k, v] of Object.entries(m.groups ?? {})) if (v !== undefined) out[k] = v;
  }
  if (r.json) {
    const p = jsonOf(row.payload);
    for (const [name, paths] of Object.entries(r.json)) { const v = paths.map((x) => at(p, x)).find((x) => x !== undefined && x !== null); if (v !== undefined) out[name] = v; }
  }
  if (r.payload) out[r.payload] = row.payload ?? '';
  if (r.fields) { const f = fieldsKind(c, row.payload); if (!f || f.kind !== r.fields) return null; out.fields = f.fields; }
  for (const [k, re] of Object.entries(r.when ?? {})) if (!new RegExp(re).test(String(out[k] ?? ''))) return null;
  for (const [k, re] of Object.entries(r.unless ?? {})) if (new RegExp(re).test(String(out[k] ?? ''))) return null;
  // Only the action's own parameters, each of its type; a missing required one is no match.
  const params: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(a.params)) {
    const v = out[name];
    if (v === undefined || v === '') { if (spec.optional) continue; return null; }
    const shape = SHAPE[spec.type];
    if (shape && !shape.test(String(v))) return null;
    params[name] = v;
  }
  return params;
}

/** The catalog action a held call is, with its parameters; `custom` when it is none. Null for a call that was refused or is no write. */
export function resolve(c: Catalog, row: CallRow): Resolved | null {
  if (!c.actions.length) return null;
  const cls = classOf(row.cls);
  if (refusal(cls) || (ACTIONS[cls] as { group: string }).group === 'policy' || cls === 'code.batch' || cls === 'code.implicit' || cls === 'code.push.own' || cls === 'page.publish') return null;
  const connector = /^mcp__.+?__(.+)$/.exec(row.tool)?.[1] ?? null;
  const line = row.command?.trim() || (connector ? '' : row.payload ?? '');
  const words = connector ? null : plainCommand(line);
  for (const a of c.actions) for (const r of a.recognize) {
    const params = matchRule(c, a, r, row, words, connector);
    if (params) return { kind: a.id, params };
  }
  return { kind: CUSTOM, params: {} };
}

// ---------- loading ----------

const git = (repo: string, args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, maxBuffer: 8 << 20 });

/** The commit a ref of the workspace repo points at; null when there is none. */
export function commitAt(repo: string, ref: string): string | null {
  try { return repo ? git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() || null : null; } catch { return null; }
}

/** Reads the catalog at a ref of the workspace repo. Never throws: a catalog that cannot be read is an empty one with `problem`. */
export function readCatalog(repo: string, ref: string): Catalog {
  const empty = (problem: string): Catalog => ({ commit: null, ref, actions: [], flows: [], fields: {}, rejected: [], problem });
  if (!repo) return empty('no workspace repo is set');
  let commit: string;
  try { commit = git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim(); } catch { return empty(`the workspace repo has no ${ref}`); }
  let names: string[];
  try { names = git(repo, ['ls-tree', '--name-only', `${commit}:${DIR}`]).split('\n').filter((n) => /^[\w.-]+\.ya?ml$/.test(n)); } catch { return empty(`${ref} has no ${DIR}/`); }
  const files: Record<string, string> = {};
  for (const n of names) { try { files[n] = git(repo, ['show', `${commit}:${DIR}/${n}`]); } catch { /* listed but unreadable: left out */ } }
  return buildCatalog(files, commit, ref);
}
