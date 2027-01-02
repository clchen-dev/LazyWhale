import { check, isCode, type LanguageFile } from '@lazywhale/language';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { API_VERSION, CONNECTOR_CATEGORIES, PERMISSIONS, SIGN_INS, type AgentInstall, type CommandDef, type ConnectorDef, type Manifest, type PartDef, type SettingDef, type SetupDef, type Text, type WatchDef } from '@lazywhale/plugin-sdk';

/** A plugin's folder as read, before any of its code runs. `problem`: why it cannot be used. */
export interface Found { id: string; dir: string; main: string; version: string; builtIn: boolean; manifest: Manifest; /** Its texts by language. */ languages: Record<string, LanguageFile>; problem: string | null }

const isText = (v: unknown): v is Text => !!v && typeof v === 'object' && typeof (v as Text).en === 'string' && Object.values(v).every((x) => typeof x === 'string');
const NAME = /^[A-Za-z][\w-]*$/;
/** The longest a command may ask for. */
const MAX_COMMAND_MS = 600_000;
export const commandsOf = (m: Manifest): CommandDef[] => (m.contributes?.commands ?? []).map((c) => (typeof c === 'string' ? { name: c } : c));

/** What a connector brings; `{ id, title }` alone is one part of the same name, watched at LazyWhale's own pace. */
export const partsOf = (d: ConnectorDef): PartDef[] => d.parts ?? [{ id: d.id, title: d.title ?? d.id, watch: {} }];
/** Every part this plugin reads: the names it may give to ctx.connectors.provide. */
export const partIds = (m: Manifest): string[] => (m.contributes?.connectors ?? []).flatMap((d) => partsOf(d).map((p) => p.id));

/** Names with a dot, no address by number and no wildcard: what is under a name is reached too. */
const hostsOk = (b: unknown) => { const h = (b as { hosts?: unknown } | null)?.hosts; return Array.isArray(h) && h.length > 0 && h.every((x) => typeof x === 'string' && /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(x)); };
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
  if (!isText(d.title) || (d.description !== undefined && !isText(d.description))) return `setting ${d.key}: title and description need a text`;
  if (!['boolean', 'number', 'text', 'choice'].includes(d.type)) return `setting ${d.key}: unknown type ${JSON.stringify(d.type)}`;
  if (d.type === 'choice' && !(Array.isArray(d.options) && d.options.length && d.options.every((o) => typeof o?.value === 'string' && isText(o.label)))) return `setting ${d.key}: options need a value and a label`;
  return settingValue(d, d.default) === undefined ? `setting ${d.key}: its default is not a value it takes` : null;
}

const isTitle = (v: unknown) => (typeof v === 'string' ? !!v.trim() : isText(v));
const isHttps = (v: unknown) => { try { return new URL(String(v)).protocol === 'https:'; } catch { return false; } };
function checkWatch(w: WatchDef): string | null {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return 'watch must be an object';
  const strange = Object.keys(w).find((k) => !['every', 'offHours', 'atLeast', 'atLeastThroughClaude', 'unseenSlower', 'deadline'].includes(k));
  if (strange) return `watch.${strange} is not known`;
  const within = (v: unknown, lo: number, hi: number) => typeof v === 'number' && v >= lo && v <= hi;
  for (const k of ['every', 'offHours'] as const) {
    const v = w[k];
    if (v !== undefined && !(Array.isArray(v) && v.length === 2 && v.every((x) => within(x, 1, 1440)) && v[0] <= v[1])) return `watch.${k} must be two numbers of minutes, the shorter first`;
  }
  for (const [k, lo, hi] of [['atLeast', 1, 1440], ['atLeastThroughClaude', 1, 1440], ['unseenSlower', 1, 20], ['deadline', 30, 900]] as const)
    if (w[k] !== undefined && !within(w[k], lo, hi)) return `watch.${k} must be between ${lo} and ${hi}`;
  return null;
}
const matches = (d: SetupDef) => { try { return !!new RegExp(d.pattern).exec(d.example)?.[0]; } catch { return false; } };
function checkSetup(d: SetupDef, m: Manifest): string | null {
  if (typeof d?.key !== 'string' || !m.config?.includes(d.key)) return 'setup: each key must be one of the plugin\'s "config"';
  if (!isText(d.title) || (d.steps !== undefined && !(Array.isArray(d.steps) && d.steps.every(isText)))) return `setup ${d.key}: a title is needed, and steps must be texts`;
  return typeof d.example === 'string' && typeof d.pattern === 'string' && matches(d) ? null : `setup ${d.key}: it needs an example and a pattern that takes it`;
}
/** What is wrong with a connector's declaration, in words; null when nothing. */
function checkConnector(d: ConnectorDef, m: Manifest): string | null {
  if (d.title === undefined ? !d.parts?.length : !isTitle(d.title)) return 'a title is needed (or parts, to add to an app another plugin connects)';
  if (d.category !== undefined && !CONNECTOR_CATEGORIES.includes(d.category)) return `unknown category ${JSON.stringify(d.category)}`;
  if (d.signIn !== undefined && !(Array.isArray(d.signIn) && d.signIn.length && d.signIn.every((s) => SIGN_INS.includes(s)))) return `signIn must be a list of ${SIGN_INS.join(', ')}`;
  const f = d.form;
  if (f !== undefined && !(typeof f?.example === 'string' && isText(f.code) && isHttps(f.url) && Array.isArray(f.steps) && f.steps.every(isText))) return 'form needs an example, a code, an https url and steps';
  if (d.setup !== undefined && !Array.isArray(d.setup)) return 'setup must be a list';
  for (const x of d.setup ?? []) { const bad = checkSetup(x, m); if (bad) return bad; }
  if (d.parts !== undefined && !(Array.isArray(d.parts) && d.parts.length)) return 'parts must be a list with something in it';
  for (const p of d.parts ?? []) {
    if (typeof p?.id !== 'string' || !NAME.test(p.id)) return `bad part name ${JSON.stringify(p?.id)}`;
    if (!isTitle(p.title)) return `part ${p.id}: a title is needed`;
    if (p.reads !== undefined && !(Array.isArray(p.reads) && p.reads.every(isText))) return `part ${p.id}: reads must be a list of texts`;
    if (p.shownAs !== undefined && !d.parts!.some((x) => x.id === p.shownAs && x.id !== p.id && x.shownAs === undefined)) return `part ${p.id}: shownAs must name another part of ${d.id}`;
    if (p.needs !== undefined && !m.config?.includes(p.needs)) return `part ${p.id}: needs must be one of the plugin's "config"`;
    const bad = p.watch === undefined ? null : checkWatch(p.watch);
    if (bad) return `part ${p.id}: ${bad}`;
  }
  return null;
}

/** What is fetched and run is named in full: where it is, how big, its sum, and which file of it. */
function installOk(i: unknown): boolean {
  const x = i as AgentInstall | null, text = (v: unknown) => typeof v === 'string' && !!v.trim();
  return !!x && typeof x === 'object' && /^[\w.+-]+$/.test(String(x.version)) && !/^\.+$/.test(x.version) && text(x.command) && [x.arm64, x.x64].every((p) =>
    !!p && /^https:\/\/[^\s]+\.(tgz|zip)$/.test(String(p.url)) && Number.isInteger(p.bytes) && p.bytes > 0 && /^(sha512-[A-Za-z0-9+/]{86}==|sha256-[A-Za-z0-9+/]{43}=)$/.test(String(p.integrity))
    && /^[\w.@+-]+(\/[\w.@+-]+)*$/.test(String(p.file)) && !String(p.file).split('/').includes('..'));
}
function checkManifest(m: Manifest, engines: unknown): string | null {
  if (!isText(m.displayName) || !isText(m.description)) return 'displayName and description need a text';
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
    else if (e.box !== undefined && typeof e.box !== 'boolean' && !hostsOk(e.box)) return `executor ${e.id}: box must be true, false or { hosts: [names of hosts] }`;
    else if (e.service !== undefined && !/^https:\/\/[a-z0-9.-]+\/?$/.test(String(e.service))) return `executor ${e.id}: service must be an https address without a path`;
    else if (e.install !== undefined && !installOk(e.install)) return `executor ${e.id}: install needs a version, a command, and for arm64 and x64 an https url, bytes, integrity (sha512- or sha256-) and the file in it`;
  if (c.pages !== undefined && !(Array.isArray(c.pages) && c.pages.every((p) => ['phone', 'feedback', 'guide'].includes(p)))) return 'contributes.pages knows only "phone", "feedback" and "guide"';
  if (c.connectors?.length && !m.permissions?.includes('connectors.provide')) return 'connectors need the permission connectors.provide';
  for (const x of c.connectors ?? []) { const bad = checkConnector(x, m); if (bad) return `connector ${x.id}: ${bad}`; }
  const parts = partIds(m), twice = parts.find((p, i) => parts.indexOf(p) !== i);
  if (twice) return `connector part ${twice} is there twice`;
  // The built-in one is not a plugin's to replace.
  if (c.executors?.some((e) => e.id === 'claude')) return 'the executor claude is built in';
  return null;
}

/** languages/*.json of a plugin, with what the user's own files say for it under "<plugin id>/<key>". */
function languagesOf(dir: string, id: string, more: Record<string, LanguageFile>): { languages: Record<string, LanguageFile>; problem: string | null } {
  const languages: Record<string, LanguageFile> = {};
  const folder = join(dir, 'languages');
  for (const f of existsSync(folder) ? readdirSync(folder).sort() : []) {
    const code = f.replace(/\.json$/, '');
    if (!f.endsWith('.json') || !isCode(code)) continue;
    let r: ReturnType<typeof check>;
    try { r = check(JSON.parse(readFileSync(join(folder, f), 'utf8'))); } catch (e) { r = { file: null, problems: [(e as Error).message] }; }
    if (!r.file || r.problems.length) return { languages: {}, problem: `languages/${f}: ${r.problems[0]}` };
    languages[code] = r.file;
  }
  if (Object.keys(languages).length && !languages.en) return { languages: {}, problem: 'languages/en.json is missing' };
  for (const [code, f] of Object.entries(more)) {
    const mine = Object.entries(f).filter(([k]) => k.startsWith(`${id}/`)).map(([k, v]) => [k.slice(id.length + 1), v]);
    if (mine.length) languages[code] = { ...Object.fromEntries(mine), ...languages[code], $language: f.$language } as LanguageFile;
  }
  return { languages, problem: null };
}
/** The manifest with "%key%" replaced by the text of that key in each language that has it. */
function withTexts(m: Manifest, languages: Record<string, LanguageFile>): { manifest: Manifest; missing: string | null } {
  let missing: string | null = null;
  const go = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const key = /^%([\w.-]+)%$/.exec(v)?.[1];
      if (!key) return v;
      if (typeof languages.en?.[key] !== 'string') { missing ??= key; return v; }
      return Object.fromEntries(Object.entries(languages).filter(([, f]) => typeof f[key] === 'string').map(([code, f]) => [code, f[key]]));
    }
    return Array.isArray(v) ? v.map(go) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x)])) : v;
  };
  return { manifest: go(m) as Manifest, missing };
}

/** The words a plugin is found by: npm's `keywords` in its package.json. */
const tagsOf = (k: unknown) => (Array.isArray(k) ? [...new Set(k.filter((x): x is string => typeof x === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,29}$/u.test(x)))].slice(0, 12) : []);
/** A plugin whose files are somewhere else (the search on GitHub): its package.json and languages, checked as `discover` does, apart from its code. Null when it is not a plugin. */
export function checkPackage(pkg: unknown, languages: Record<string, LanguageFile>): { manifest: Manifest; version: string; tags: string[]; problem: string | null } | null {
  const p = pkg as { version?: unknown; keywords?: unknown; engines?: { lazywhale?: string }; lazywhale?: Manifest } | null, raw = p?.lazywhale;
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^[a-z0-9-]+\.[a-z0-9-]+$/.test(raw.id)) return null;
  const { manifest, missing } = withTexts(raw, languages);
  let problem = missing ? `the text %${missing}% is not in languages/en.json` : null;
  // Written by somebody else, maybe for a later version: what does not have the expected shape must not stop the list.
  try { problem ??= checkManifest(manifest, p!.engines?.lazywhale); } catch (e) { problem = (e as Error).message; }
  const c = manifest.contributes;
  const clean: Manifest = { id: raw.id, displayName: isText(manifest.displayName) ? manifest.displayName : { en: raw.id }, description: isText(manifest.description) ? manifest.description : { en: '' },
    permissions: Array.isArray(manifest.permissions) ? manifest.permissions.filter((x) => typeof x === 'string') : [],
    contributes: Object.fromEntries((['executors', 'connectors', 'tools'] as const).filter((k) => Array.isArray(c?.[k])).map((k) => [k, c![k]])) };
  return { manifest: clean, version: typeof p!.version === 'string' ? p!.version.slice(0, 40) : '0.0.0', tags: tagsOf(p!.keywords), problem };
}

function readOne(dir: string, builtIn: boolean, more: Record<string, LanguageFile>): Found | null {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) return null;
  const bad = (id: string, problem: string): Found => ({ id, dir, main: '', version: '', builtIn, manifest: { id, displayName: { en: id }, description: { en: '' } }, languages: {}, problem });
  const folder = dir.split(sep).at(-1)!;
  let pkg: { version?: string; main?: string; engines?: { lazywhale?: string }; lazywhale?: Manifest };
  try { pkg = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return bad(folder, `package.json cannot be read: ${(e as Error).message}`); }
  const raw = pkg.lazywhale;
  if (!raw) return null;
  if (typeof raw.id !== 'string' || !/^[a-z0-9-]+\.[a-z0-9-]+$/.test(raw.id)) return bad(folder, 'its id must look like publisher.name');
  if (raw.id.startsWith('lazywhale.') && !builtIn) return bad(folder, 'only built-in plugins may use the publisher name lazywhale');
  const main = resolve(dir, pkg.main ?? 'index.js');
  const { languages, problem: unread } = languagesOf(dir, raw.id, more), { manifest: m, missing } = withTexts(raw, languages);
  let problem = unread ?? (missing ? `the text %${missing}% is not in languages/en.json` : checkManifest(m, pkg.engines?.lazywhale));
  if (!problem) { try { if (!realpathSync(main).startsWith(realpathSync(dir) + sep)) problem = 'main is outside its folder'; } catch { problem = `main is missing: ${pkg.main ?? 'index.js'}`; } }
  return { id: m.id, dir, main, version: pkg.version ?? '0.0.0', builtIn, manifest: isText(m.displayName) && isText(m.description) ? m : { ...m, displayName: { en: m.id }, description: { en: '' } }, languages, problem };
}

/** The plugins in these folders. An id, a tool, a card kind, an executor or a connector belongs to the first that declares it; the later plugin is refused. */
export function discover(roots: { dir: string; builtIn: boolean }[], more: Record<string, LanguageFile> = {}): Found[] {
  const out: Found[] = [];
  const owner = new Map<string, string>();
  for (const root of roots) {
    if (!existsSync(root.dir)) continue;
    for (const name of readdirSync(root.dir).sort()) {
      const f = readOne(join(root.dir, name), root.builtIn, more);
      if (!f) continue;
      if (out.some((x) => x.id === f.id)) { console.warn(`plugin ${f.id} in ${f.dir} is ignored: another folder has that id`); continue; }
      const c = f.manifest.contributes ?? {};
      const names = f.problem ? [] : [...(c.tools ?? []).map((t) => `tool ${t.name}`), ...(c.cards ?? []).map((k) => `card kind ${k}`), ...(c.executors ?? []).map((e) => `executor ${e.id}`), ...partIds(f.manifest).map((id) => `connector ${id}`), ...(c.connectors ?? []).filter((x) => x.title !== undefined).map((x) => `app ${x.id}`)];
      const taken = names.find((n) => owner.has(n));
      if (taken) f.problem = `${taken} already belongs to ${owner.get(taken)}`;
      else for (const n of names) owner.set(n, f.id);
      out.push(f);
    }
  }
  return out;
}
