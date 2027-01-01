import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { API_VERSION, PERMISSIONS, type CommandDef, type Manifest, type SettingDef, type Text } from '@lazywhale/plugin-sdk';

/** A plugin's folder as read, before any of its code runs. `problem`: why it cannot be used. */
export interface Found { id: string; dir: string; main: string; version: string; builtIn: boolean; manifest: Manifest; problem: string | null }

const isText = (v: unknown): v is Text => !!v && typeof (v as Text).en === 'string' && typeof (v as Text).zh === 'string';
const NAME = /^[A-Za-z][\w-]*$/;
/** The longest a command may ask for. */
const MAX_COMMAND_MS = 600_000;
export const commandsOf = (m: Manifest): CommandDef[] => (m.contributes?.commands ?? []).map((c) => (typeof c === 'string' ? { name: c } : c));

/** `^a.b.c`, `>=a.b.c` or `a.b.c`. Below 1.0 a caret allows only patches, as in npm. */
export function versionOk(range: unknown, have = API_VERSION): boolean {
  const m = typeof range === 'string' ? /^(\^|>=)?(\d+)\.(\d+)\.(\d+)$/.exec(range.trim()) : null;
  if (!m) return false;
  const [a, b, c] = have.split('.').map(Number) as [number, number, number];
  const [x, y, z] = [Number(m[2]), Number(m[3]), Number(m[4])];
  const atLeast = a > x || (a === x && (b > y || (b === y && c >= z)));
  if (m[1] === '>=') return atLeast;
  if (m[1] === '^') return atLeast && a === x && (x > 0 || b === y);
  return a === x && b === y && c === z;
}

/** The value as it is kept, or undefined when the setting does not take it. */
export function settingValue(d: SettingDef, v: unknown): boolean | number | string | undefined {
  if (d.type === 'boolean') return typeof v === 'boolean' ? v : undefined;
  if (d.type === 'number') return typeof v === 'number' && Number.isFinite(v) && v >= (d.min ?? -Infinity) && v <= (d.max ?? Infinity) ? v : undefined;
  if (d.type === 'choice') return d.options.some((o) => o.value === v) ? v as string : undefined;
  return typeof v === 'string' && v.length <= 2000 ? v : undefined;
}
function checkSetting(d: SettingDef): string | null {
  if (!d || typeof d.key !== 'string' || !NAME.test(d.key)) return `bad setting name ${JSON.stringify(d?.key)}`;
  if (!isText(d.title) || (d.description !== undefined && !isText(d.description))) return `setting ${d.key}: title and description need "en" and "zh"`;
  if (!['boolean', 'number', 'text', 'choice'].includes(d.type)) return `setting ${d.key}: unknown type ${JSON.stringify(d.type)}`;
  if (d.type === 'choice' && !(Array.isArray(d.options) && d.options.length && d.options.every((o) => typeof o?.value === 'string' && isText(o.label)))) return `setting ${d.key}: options need a value and a label`;
  return settingValue(d, d.default) === undefined ? `setting ${d.key}: its default is not a value it takes` : null;
}

function check(m: Manifest, engines: unknown): string | null {
  if (!isText(m.displayName) || !isText(m.description)) return 'displayName and description need "en" and "zh"';
  if (!versionOk(engines)) return `it is made for LazyWhale plugin API ${JSON.stringify(engines ?? 'none')}; this is ${API_VERSION}`;
  const strange = (m.permissions ?? []).find((p) => !Object.hasOwn(PERMISSIONS, p));
  if (strange) return `unknown permission ${strange}`;
  const c = m.contributes ?? {};
  for (const n of [...commandsOf(m).map((x) => x?.name), ...(c.cards ?? []), ...(c.tools ?? []).map((t) => t.name), ...(c.schedules ?? []).map((s) => s.id), ...(c.executors ?? []).map((e) => e?.id), ...(c.connectors ?? []).map((x) => x?.id)])
    if (typeof n !== 'string' || !NAME.test(n)) return `bad name ${JSON.stringify(n)}`;
  for (const x of commandsOf(m)) {
    if (x.timeoutMs !== undefined && !(x.timeoutMs >= 1000 && x.timeoutMs <= MAX_COMMAND_MS)) return `command ${x.name}: timeoutMs must be between 1000 and ${MAX_COMMAND_MS}`;
    if (x.file !== undefined && x.file !== 'in' && x.file !== 'out') return `command ${x.name}: file must be "in" or "out"`;
  }
  for (const list of [m.settings, m.config]) if (list !== undefined && !(Array.isArray(list) && list.every((k) => typeof k === 'string'))) return 'settings and config must be lists of names';
  if (m.enabledByDefault !== undefined && typeof m.enabledByDefault !== 'boolean') return 'enabledByDefault must be true or false';
  if (c.settings !== undefined && !Array.isArray(c.settings)) return 'contributes.settings must be a list';
  const own = new Set<string>();
  for (const d of c.settings ?? []) {
    const bad = checkSetting(d) ?? (own.has(d.key) || m.settings?.includes(d.key) ? `setting ${d.key} is there twice` : null);
    if (bad) return bad;
    own.add(d.key);
  }
  for (const s of c.schedules ?? []) if (!(s.everyMs >= 1000)) return `schedule ${s.id}: everyMs must be at least 1000`;
  for (const t of c.tools ?? []) if (!t.title || !t.description || (t.inputSchema as { type?: unknown } | undefined)?.type !== 'object') return `tool ${t.name}: title, description and an object inputSchema are needed`;
  if (c.executors?.length && !m.permissions?.includes('executors.provide')) return 'executors need the permission executors.provide';
  for (const e of c.executors ?? []) if (typeof e.title !== 'string' || !e.title.trim()) return `executor ${e.id}: a title is needed`;
  if (c.connectors?.length && !m.permissions?.includes('connectors.provide')) return 'connectors need the permission connectors.provide';
  for (const x of c.connectors ?? []) if (typeof x.title !== 'string' || !x.title.trim()) return `connector ${x.id}: a title is needed`;
  // The built-in one is not a plugin's to replace.
  if (c.executors?.some((e) => e.id === 'claude')) return 'the executor claude is built in';
  return null;
}

function readOne(dir: string, builtIn: boolean): Found | null {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) return null;
  const bad = (id: string, problem: string): Found => ({ id, dir, main: '', version: '', builtIn, manifest: { id, displayName: { en: id, zh: id }, description: { en: '', zh: '' } }, problem });
  const folder = dir.split(sep).at(-1)!;
  let pkg: { version?: string; main?: string; engines?: { lazywhale?: string }; lazywhale?: Manifest };
  try { pkg = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return bad(folder, `package.json cannot be read: ${(e as Error).message}`); }
  const m = pkg.lazywhale;
  if (!m) return null;
  if (typeof m.id !== 'string' || !/^[a-z0-9-]+\.[a-z0-9-]+$/.test(m.id)) return bad(folder, 'its id must look like publisher.name');
  if (m.id.startsWith('lazywhale.') && !builtIn) return bad(folder, 'only built-in plugins may use the publisher name lazywhale');
  const main = resolve(dir, pkg.main ?? 'index.js');
  let problem = check(m, pkg.engines?.lazywhale);
  if (!problem) { try { if (!realpathSync(main).startsWith(realpathSync(dir) + sep)) problem = 'main is outside its folder'; } catch { problem = `main is missing: ${pkg.main ?? 'index.js'}`; } }
  return { id: m.id, dir, main, version: pkg.version ?? '0.0.0', builtIn, manifest: isText(m.displayName) && isText(m.description) ? m : { ...m, displayName: { en: m.id, zh: m.id }, description: { en: '', zh: '' } }, problem };
}

/** The plugins in these folders. An id, a tool, a card kind, an executor or a connector belongs to the first that declares it; the later plugin is refused. */
export function discover(roots: { dir: string; builtIn: boolean }[]): Found[] {
  const out: Found[] = [];
  const owner = new Map<string, string>();
  for (const root of roots) {
    if (!existsSync(root.dir)) continue;
    for (const name of readdirSync(root.dir).sort()) {
      const f = readOne(join(root.dir, name), root.builtIn);
      if (!f) continue;
      if (out.some((x) => x.id === f.id)) { console.warn(`plugin ${f.id} in ${f.dir} is ignored: another folder has that id`); continue; }
      const c = f.manifest.contributes ?? {};
      const names = f.problem ? [] : [...(c.tools ?? []).map((t) => `tool ${t.name}`), ...(c.cards ?? []).map((k) => `card kind ${k}`), ...(c.executors ?? []).map((e) => `executor ${e.id}`), ...(c.connectors ?? []).map((x) => `connector ${x.id}`)];
      const taken = names.find((n) => owner.has(n));
      if (taken) f.problem = `${taken} already belongs to ${owner.get(taken)}`;
      else for (const n of names) owner.set(n, f.id);
      out.push(f);
    }
  }
  return out;
}
