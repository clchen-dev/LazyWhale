import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { config } from '../config.ts';
import { tr } from '../i18n.ts';
import { findSecrets, maskSecrets } from '../secrets.ts';
import { run as runProgram } from '../sh.ts';
import { namesWhale } from './gateHarden.ts';
import type { Preset, PresetCall, PresetTool, RawAnswer, Verdict } from './localPreset.ts';

/*
 * Chrome, the user's own, with the sign-ins it has (docs/LOCAL-TOOLS.md): Microsoft's Playwright MCP, through its
 * official extension. Each task has tabs of its own and sees no others.
 *
 * Runs at once: opening a page, reading it, a picture of it, its own tabs. Waits for the user: clicking, typing,
 * choosing, uploading; the card shows the element as the page has it now, not as the agent calls it. Refused:
 * LazyWhale's own page, other addresses than web pages, password fields. Not offered: running scripts, the network log.
 */

const VERSION = '0.0.88';
const EXT = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const STORE = `https://chromewebstore.google.com/detail/playwright-extension/${EXT}`;
const TOKEN = 'PLAYWRIGHT_MCP_EXTENSION_TOKEN';
const SHIPPED = join(config.root, 'app/server/local-tools/chrome');
const HOME = join(config.dataDir, 'tools/chrome');
const PROGRAM = join(HOME, 'program');
const MAX_URL = 1000, MAX_FILE = 50 * 1024 * 1024;

// ---------- Chrome on this Mac ----------

// LAZYWHALE_CHROME, _CHROME_DATA and _NPM are a test's stand-ins.
const app = (): string | null => (process.env.LAZYWHALE_CHROME ? [process.env.LAZYWHALE_CHROME] : ['/Applications', join(homedir(), 'Applications')].map((d) => join(d, 'Google Chrome.app/Contents/MacOS/Google Chrome'))).find(existsSync) ?? null;
const dataOf = () => process.env.LAZYWHALE_CHROME_DATA || join(homedir(), 'Library/Application Support/Google/Chrome');
/** The profile used last, and the one that has the extension (that one first, when it does). */
function profiles(): { last: string; has: string | null } {
  let last = 'Default';
  try { const p = (JSON.parse(readFileSync(join(dataOf(), 'Local State'), 'utf8')) as { profile?: { last_used?: unknown } }).profile?.last_used; if (typeof p === 'string' && /^[\w .-]+$/.test(p)) last = p; } catch { /* never started */ }
  const has = (p: string) => existsSync(join(dataOf(), p, 'Extensions', EXT));
  if (has(last)) return { last, has: last };
  try { return { last, has: readdirSync(dataOf()).find((p) => /^(Default|Profile \d+)$/.test(p) && has(p)) ?? null }; } catch { return { last, has: null }; }
}
/** Chrome's lock on its data folder names its process: `<host>-<pid>`. */
function running(): boolean {
  try { process.kill(Number(/-(\d+)$/.exec(readlinkSync(join(dataOf(), 'SingletonLock')))![1]), 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
/** `url` null: only Chrome, behind the window in use. */
const openIn = (profile: string, url: string | null) => new Promise<void>((ok, no) => {
  const own = process.env.LAZYWHALE_CHROME_DATA ? [`--user-data-dir=${dataOf()}`] : [];
  // Through `open`, so that a Chrome it starts is not LazyWhale's own process and does not end with it.
  execFile('/usr/bin/open', [...(url ? [] : ['-g']), '-n', '-a', dirname(dirname(dirname(app()!))), '--args', ...own, `--profile-directory=${profile}`, ...(url ? [url] : [])], { timeout: 15_000 }, (e) => (e ? no(e) : ok()));
});

// ---------- reading a page ----------

interface Node { depth: number; role: string; name: string; ref: string | null; flags: string[]; value: string; url?: string; up: Node | null; kids: Node[] }
const quoted = (s: string) => { try { const v = JSON.parse(s) as unknown; return typeof v === 'string' ? v : s; } catch { return s; } };
/** The elements of a snapshot. A ref is read only where the program writes it: after the role and the quoted name, never out of the page's own text. */
export function readSnapshot(text: string): Node[] {
  const from = /^### Snapshot.*\n```yaml\n/m.exec(text);
  if (!from) return [];
  const body = text.slice(from.index + from[0].length), end = /^```$/m.exec(body);
  const out: Node[] = [], path: Node[] = [];
  for (const line of (end ? body.slice(0, end.index) : body).split('\n')) {
    const m = /^( *)- (.*)$/.exec(line);
    if (!m) continue;
    let key = m[2]!, value = '';
    // A line with special characters is quoted whole, as YAML does it.
    const q = /^'((?:[^']|'')*)'(?::\s*(.*))?$/.exec(key) ?? /^("(?:[^"\\]|\\.)*")(?::\s*(.*))?$/.exec(key);
    const whole = q ? (q[1]!.startsWith('"') ? quoted(q[1]!) : q[1]!.replace(/''/g, "'")) : null;
    const k = /^([a-zA-Z]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]*\])*)/.exec(whole ?? key);
    if (!k) { const u = /^\/url: (.*)$/.exec(whole ?? m[2]!); if (u && path.at(-1)) { while (path.length && path.at(-1)!.depth >= m[1]!.length) path.pop(); if (path.length) path.at(-1)!.url = quoted(u[1]!); } continue; }
    if (q) value = q[2] ?? ''; else { key = key.slice(k[0].length); value = key.startsWith(':') ? key.slice(1).trim() : ''; }
    if (q && whole!.length !== k[0].length) continue;
    const flags = [...k[3]!.matchAll(/\[([^\]]*)\]/g)].map((x) => x[1]!);
    const depth = m[1]!.length;
    while (path.length && path.at(-1)!.depth >= depth) path.pop();
    const n: Node = { depth, role: k[1]!, name: k[2] ? quoted(k[2]) : '', ref: flags.find((f) => /^ref=(f\d+)?e\d+$/.test(f))?.slice(4) ?? null, flags, value: value.startsWith('"') ? quoted(value) : value, up: path.at(-1) ?? null, kids: [] };
    n.up?.kids.push(n); path.push(n); out.push(n);
  }
  return out;
}
const cut = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const inside = (n: Node): string => [n.name || n.value, ...n.kids.map(inside)].filter(Boolean).join(' ');
const AROUND = new Set(['row', 'listitem', 'article', 'dialog', 'alertdialog', 'form', 'group', 'region', 'treeitem', 'option', 'menu', 'navigation']);
const titled = (n: Node) => `${n.role} "${cut(n.name || inside(n), 160)}"${n.flags.includes('checked') ? ' (checked)' : ''}`;
/** An element as the card names it. Where others are called the same, also what stands around it, or else which one it is. */
function naming(all: Node[], n: Node): { element: string; near?: string } {
  const element = titled(n), same = all.filter((x) => x.ref && titled(x) === element);
  if (same.length < 2 && (n.name || inside(n))) return { element };
  const near = (x: Node) => { for (let u = x.up; u; u = u.up) if (AROUND.has(u.role)) { const t = cut(inside(u), 160); if (t && t !== cut(inside(x), 160)) return `${u.role}: ${t}`; } return ''; };
  const mine = near(n);
  if (mine && same.filter((x) => near(x) === mine).length === 1) return { element, near: mine };
  return { element: same.length > 1 ? `${element} (${same.indexOf(n) + 1}/${same.length})` : element, ...(mine ? { near: mine } : {}) };
}
const FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
/** What is filled in on the page: a click on "Send" is approved for the text it sends. */
function filled(all: Node[], hide: (s: string) => string): string[] {
  const whole = (v: string) => { const t = v.trim(); return t.length > 4000 ? `${t.slice(0, 4000)}… (${t.length}, ${createHash('sha256').update(t).digest('hex').slice(0, 12)})` : t; };
  const on = all.filter((n) => (n.role === 'checkbox' || n.role === 'radio' || n.role === 'switch') && n.flags.includes('checked')).map((n) => titled(n));
  return [...all.filter((n) => FIELDS.has(n.role)).map((n) => ({ n, v: n.value || (n.role === 'combobox' ? n.kids.find((k) => k.flags.includes('selected'))?.name ?? '' : n.kids.map(inside).join(' ')) }))
    .filter((x) => x.v.trim()).map(({ n, v }) => `${cut(n.name, 60) || n.role}: ${hide(whole(v))}`), ...on].slice(0, 60);
}

interface Look { top: string; frames: string[]; passwords: string[]; els: ({ at: string; pw: boolean } | null)[] }
interface Modal { url: string; kind: 'dialog' | 'file'; text: string }
const REF = /^(f\d+)?e\d+$/;
/** LazyWhale's own look at the page: every frame's address, what password fields hold, and where the elements asked about are. */
async function look(c: PresetCall, refs: string[] = []): Promise<Look | Modal> {
  const code = `async (page) => {
    const frames = [], passwords = [], els = [];
    for (const f of page.frames()) {
      frames.push(f.url());
      try { passwords.push(...await f.evaluate(() => { const all = [], walk = (r) => { for (const e of r.querySelectorAll('*')) { if (e.matches('input[type=password]') && e.value) all.push(e.value); if (e.shadowRoot) walk(e.shadowRoot); } }; walk(document); return all; })); } catch {}
    }
    for (const r of ${JSON.stringify(refs)}) try { els.push(await page.locator('aria-ref=' + r).evaluate((e) => ({ at: location.href, pw: e.matches('input[type=password]') }), undefined, { timeout: 2000 })); } catch { els.push(null); }
    return { top: page.url(), frames, passwords, els };
  }`;
  const r = await c.call('browser_run_code_unsafe', { code });
  const j = /^### Result\n(\{.*\})$/m.exec(r.text);
  if (!r.isError && j) return JSON.parse(j[1]!) as Look;
  // A dialog or a file chooser is open: the page answers nothing else until that is dealt with. The title is left out then.
  const t = (await c.call('browser_tabs', { action: 'list' })).text;
  const url = /^- \d+: \(current\) \[\]\((.*)\)$/m.exec(t)?.[1], at = t.indexOf('\n### Modal state\n- [');
  if (!url || at < 0) throw new Error(cut(r.text.replace(/^### Error\n/, ''), 400) || 'the page cannot be read');
  const m = t.slice(at + 20);
  const d = /^"(\w+)" dialog with message "([\s\S]*)"\]: can be handled by/.exec(m);
  return { url, kind: d ? 'dialog' : 'file', text: d ? `${d[1]}: ${d[2]}` : '' };
}
const isModal = (x: Look | Modal): x is Modal => 'kind' in x;
const hostOf = (url: string): string => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.host : ''; } catch { return ''; } };
const isWhale = (url: string) => { let href = url; try { href = decodeURIComponent(new URL(url).href); } catch { /* as it is */ } return namesWhale(url) || namesWhale(href); };
const masked = (s: string) => maskSecrets(s, '•••').text;
const shownUrl = (url: string) => { const u = new URL(url); return url.length <= 300 && !findSecrets(url, 'x').length ? url : cut(masked(u.origin + u.pathname), 300); };

// ---------- its tools ----------

const S = { type: 'string' }, B = { type: 'boolean' };
const DATA = ' Runs at once.', ASKS = ' Waits for the user\'s approval, unless they allowed this site for the task.';
const AT = { ...S, description: 'The element\'s ref (like e12) in the last browser_snapshot' };
/** The fields each tool keeps. What is not here is not offered: scripts, the network log, files of its choice. */
const OFFERED: Record<string, { fields: string[]; asks?: boolean }> = {
  browser_navigate: { fields: ['url'] }, browser_navigate_back: { fields: [] }, browser_snapshot: { fields: ['target', 'depth'] }, browser_find: { fields: ['text', 'regex', 'maxResults'] },
  browser_take_screenshot: { fields: ['target', 'type', 'fullPage', 'scale'] }, browser_wait_for: { fields: ['time', 'text', 'textGone'] }, browser_console_messages: { fields: ['level', 'all'] },
  browser_tabs: { fields: ['action', 'index', 'url'] }, browser_close: { fields: [] }, browser_hover: { fields: ['target'] },
  browser_click: { fields: ['target', 'doubleClick', 'button', 'modifiers'], asks: true }, browser_type: { fields: ['target', 'text', 'submit', 'slowly'], asks: true },
  browser_fill_form: { fields: ['fields'], asks: true }, browser_select_option: { fields: ['target', 'values'], asks: true }, browser_drag: { fields: ['startTarget', 'endTarget'], asks: true },
  browser_press_key: { fields: ['key'], asks: true }, browser_handle_dialog: { fields: ['accept', 'promptText'], asks: true }, browser_file_upload: { fields: ['paths'], asks: true },
};
const MORE: Record<string, string> = {
  browser_navigate: ' Use it to open a link too (its /url is in the snapshot). The page is not returned: call browser_snapshot next.',
  browser_press_key: ' PageUp, PageDown, Home and End run at once.', browser_handle_dialog: ' Dismissing one runs at once.',
  browser_file_upload: ' Only files in this task\'s folder; click the upload button first. Without paths it closes the file chooser.',
  browser_type: ' Not for passwords: ask the user to sign in themselves in Chrome.',
};
function adapt(t: PresetTool): PresetTool | null {
  const o = OFFERED[t.name];
  if (!o) return null;
  const s = t.inputSchema as { properties?: Record<string, unknown>; required?: string[] }, had = s.properties ?? {};
  const properties = Object.fromEntries(o.fields.filter((f) => f in had).map((f) => [f, /arget$/.test(f) ? AT : had[f]]));
  if (t.name === 'browser_fill_form') properties.fields = { type: 'array', minItems: 1, maxItems: 40, items: { type: 'object', additionalProperties: false, required: ['target', 'name', 'type', 'value'], properties: { target: AT, name: S, type: { ...S, enum: ['textbox', 'checkbox', 'radio', 'combobox', 'slider'] }, value: S } } };
  if (t.name === 'browser_handle_dialog') properties.accept = B;
  return { name: t.name, description: `${t.name === 'browser_close' ? 'Close this task\'s tab.' : t.description.split(/\n|\. /)[0]!.replace(/\.?$/, '.')}${MORE[t.name] ?? ''}${o.asks ? ASKS : DATA}`, inputSchema: { type: 'object', additionalProperties: false, properties, required: (s.required ?? []).filter((r) => r in properties) } };
}

// ---------- which call runs ----------

const ALLOW: Verdict = { do: 'allow' };
const soft = (reason: string): Verdict => ({ do: 'refuse', soft: true, reason: `LazyWhale: ${reason}` });
const refs = (...v: unknown[]) => v.every((r) => typeof r === 'string' && REF.test(r));
const NOT_REF = 'name the element by its ref in the last browser_snapshot, like e12.';
const GONE = 'that element is not on the page any more, or the page changed. Call browser_snapshot, then use the new ref.';
const WHALE = () => tr('localTools.itsOwnPageIs');

/** An address as Chrome will read it. */
function address(raw: unknown): URL | null {
  const t = String(raw ?? '').trim();
  if (t === 'about:blank') return new URL(t);
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t) ? t : `${/^(localhost|127\.|\[::1\])/.test(t) ? 'http' : 'https'}://${t}`); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u : null; } catch { return null; }
}
const word = (x: string, n = 60) => cut(x, n);

function ask(c: PresetCall, site: string, top: string, summary: string, payload: Record<string, unknown>): Verdict {
  if (!site) return soft('no web page is open in this tab.');
  // An element of another site inside the page: both have to be allowed.
  if (c.allowed(site) && (!top || top === site || c.allowed(top))) return ALLOW;
  return { do: 'ask', site, summary, payload: { ...payload, site, ...(top && top !== site ? { inside: top } : {}) } };
}
async function judge(c: PresetCall, tool: string, input: Record<string, unknown>): Promise<Verdict> {
  if (!OFFERED[tool]) return { do: 'refuse', reason: `LazyWhale: ${tool} is not offered.` };
  if (tool === 'browser_navigate' || (tool === 'browser_tabs' && input.url !== undefined)) {
    const u = address(input.url);
    if (!u) return { do: 'refuse', reason: tr('localTools.onlyWebPages') };
    if (isWhale(u.href) || isWhale(String(input.url))) return { do: 'refuse', reason: WHALE() };
    // A long address can carry a page's content away.
    return u.href.length > MAX_URL ? ask(c, u.host, '', tr('localTools.openALong', { site: u.host }), { do: 'open', url: u.href }) : ALLOW;
  }
  if (!OFFERED[tool]!.asks) return input.target === undefined || refs(input.target) ? ALLOW : soft(NOT_REF);
  const key = tool === 'browser_press_key' ? String(input.key ?? '') : '';
  if (/^(PageUp|PageDown|Home|End)$/.test(key)) return ALLOW;
  if (tool === 'browser_handle_dialog' && input.accept !== true) return ALLOW;
  if (tool === 'browser_file_upload' && !(Array.isArray(input.paths) && input.paths.length)) return ALLOW;

  const fields = tool === 'browser_fill_form' ? (input.fields as { target?: unknown; value?: unknown }[]) : [];
  const wanted = tool === 'browser_drag' ? [input.startTarget, input.endTarget] : tool === 'browser_fill_form' ? (Array.isArray(fields) ? fields.map((f) => f?.target) : [undefined]) : 'target' in input || /click|type|select/.test(tool) ? [input.target] : [];
  if (!refs(...wanted)) return soft(NOT_REF);
  // The page as it is now: an element that changed since the agent looked has another ref and is not found.
  const snap = await c.call('browser_snapshot'), all = readSnapshot(snap.text);
  const els = wanted.map((r) => all.find((n) => n.ref === r));
  const focus = key ? all.findLast((n) => n.flags.includes('active') && n.ref) : undefined;
  const l = await look(c, [...wanted, ...(focus ? [focus.ref] : [])] as string[]);
  if (isModal(l)) {
    if (isWhale(l.url)) return { do: 'refuse', reason: WHALE() };
    const site = hostOf(l.url);
    if (l.kind === 'dialog' && tool === 'browser_handle_dialog')
      return ask(c, site, site, tr('localTools.acceptDialog', { site }), { do: 'accept', dialog: masked(l.text.slice(0, 2000)), ...(input.promptText !== undefined ? { text: input.promptText } : {}), page: shownUrl(l.url) });
    if (l.kind === 'file' && tool === 'browser_file_upload') {
      const files = handOver(c, input.paths as unknown[]);
      return typeof files === 'string' ? soft(files) : ask(c, site, site, tr('localTools.upload', { n: files.length, site }), { do: 'upload', files: files.map((f) => `${f.shown} (${f.size} bytes, ${f.sha.slice(0, 16)})`), page: shownUrl(l.url) });
    }
    return soft(l.kind === 'dialog' ? `a dialog is open: ${cut(l.text, 300)}. Answer it with browser_handle_dialog.` : 'a file chooser is open. Use browser_file_upload, without paths to close it.');
  }
  if (tool === 'browser_handle_dialog') return soft('no dialog is open.');
  if (tool === 'browser_file_upload') return soft('no file chooser is open: click the upload button first.');
  if ([l.top, ...l.frames].some(isWhale)) return { do: 'refuse', reason: WHALE() };
  if (els.some((e) => !e) || l.els.slice(0, wanted.length).some((e) => !e)) return soft(GONE);
  const at = l.els, top = hostOf(l.top);
  const writes = tool === 'browser_type' || tool === 'browser_fill_form' || (key.length === 1);
  if (writes && at.some((e) => e?.pw)) return soft(tr('localTools.passwordsAreYours'));
  const sites = [...new Set(at.map((e) => hostOf(e!.at) || top))];
  if (sites.length > 1) return soft('these elements are on different sites; take them one at a time.');
  const site = sites[0] ?? top;
  const hide = (s: string) => masked(l.passwords.some((p) => p && s.includes(p)) ? '•••' : s);
  const names = els.map((n) => { const x = naming(all, n!); return { element: hide(x.element), ...(x.near ? { near: hide(x.near) } : {}) }; });
  const page = site && l.top ? { page: top ? shownUrl(l.top) : l.top.slice(0, 60) } : {}, on = { ...page }, form = filled(all, hide), has = form.length ? { filled: form } : {};
  const first = word(names[0]?.element ?? '');
  switch (tool) {
    case 'browser_click': return ask(c, site, top, tr('localTools.click', { element: first, site }), { do: 'click', ...names[0], ...(els[0]!.url ? { url: hide(cut(els[0]!.url, 1000)) } : {}), ...(input.doubleClick ? { double: true } : {}), ...(input.button && input.button !== 'left' ? { button: input.button } : {}), ...(Array.isArray(input.modifiers) && input.modifiers.length ? { modifiers: input.modifiers } : {}), ...on, ...has });
    case 'browser_type': return ask(c, site, top, tr('localTools.type', { element: first, site }), { do: 'type', ...names[0], text: String(input.text ?? ''), ...(input.submit ? { submit: true } : {}), ...on, ...(input.submit ? has : {}) });
    case 'browser_fill_form': return ask(c, site, top, tr('localTools.fillIn', { n: names.length, site }), { do: 'fill', fields: names.map((n, i) => `${n.element}${'near' in n ? ` [${n.near}]` : ''} = ${String(fields[i]!.value ?? '')}`), ...on });
    case 'browser_select_option': return ask(c, site, top, tr('localTools.choose', { element: first, site }), { do: 'choose', ...names[0], values: input.values, ...on });
    case 'browser_drag': return ask(c, site, top, tr('localTools.drag', { element: first, site }), { do: 'drag', ...names[0], to: names[1]!.element, ...on });
    default: {
      const f = focus ? naming(all, focus) : null;
      return ask(c, site, top, tr('localTools.press', { key: word(key, 30), site }), { do: 'press', key, ...(f ? { element: hide(f.element) } : {}), ...on, ...has });
    }
  }
}

/** The files of an upload, copied where no session writes: what was looked at and approved is what goes out. Or why not. */
function handOver(c: PresetCall, paths: unknown[]): string | { shown: string; path: string; size: number; sha: string }[] {
  if (!c.workdir) return 'this task has no folder to take files from.';
  const root = realpathSync(c.workdir);
  const out = [];
  for (const p of paths) {
    let real: string;
    try { real = realpathSync(resolve(root, String(p))); } catch { return `there is no file ${String(p)}.`; }
    if (!real.startsWith(root + sep)) return `only files in this task's folder can be uploaded: ${String(p)} is outside it.`;
    const s = statSync(real);
    if (!s.isFile() || s.size > MAX_FILE) return `${String(p)} is not a file, or is over 50 MB.`;
    const content = readFileSync(real), sha = createHash('sha256').update(content).digest('hex');
    const leak = findSecrets(content.toString('utf8'), 'x')[0] ?? findSecrets(String(p), 'x')[0];
    if (leak) return `${String(p)} holds a secret (${leak.kind}), so it is not uploaded.`;
    const to = join(c.folder, 'upload', sha, basename(real));
    if (!existsSync(to)) { mkdirSync(dirname(to), { recursive: true, mode: 0o700 }); writeFileSync(to, content, { mode: 0o600 }); }
    out.push({ shown: real.slice(root.length + 1), path: to, size: content.length, sha });
  }
  return out;
}

async function run(c: PresetCall, tool: string, input: Record<string, unknown>, _v: Verdict): Promise<RawAnswer> {
  let args = input;
  if (input.url !== undefined) args = { ...input, url: address(input.url)!.href };
  if (tool === 'browser_take_screenshot') args = { scale: 'css', ...input };
  if (tool === 'browser_file_upload' && Array.isArray(input.paths) && input.paths.length) {
    const files = handOver(c, input.paths);
    if (typeof files === 'string') throw new Error(files);
    const was = _v.do === 'ask' ? (_v.payload.files as string[]) : null;
    if (was && files.some((f, i) => !was[i]?.includes(f.sha.slice(0, 16)))) throw new Error('a file changed after this was approved; call it again');
    args = { paths: files.map((f) => f.path) };
  }
  const r = await c.call(tool, args);
  if (tool === 'browser_close') return r;
  // A page can lead anywhere by itself, so where it ended up is looked at before anything of it goes to the task.
  const l = await look(c);
  if ((isModal(l) ? [l.url] : [l.top, ...l.frames]).some(isWhale)) {
    if (isModal(l)) await c.call('browser_handle_dialog', { accept: false }).catch(() => undefined);
    await c.call('browser_navigate', { url: 'about:blank' });
    return { text: WHALE(), isError: true, content: [{ type: 'text', text: WHALE() }] };
  }
  const pw = isModal(l) ? [] : [...new Set(l.passwords)].sort((a, b) => b.length - a.length);
  const clean = (t: string) => {
    let s = t.replace(/^- New console entries: .*\n?/gm, '').replace(/^### Events\n(?=###|$)/gm, '').replace(/^.*\]\((?:\.\/|[^)\s]*\/)?out\/[^)]*\).*\n?/gm, '');
    // A short one would take half the page with it: only where it stands as a field's value.
    for (const p of pw) s = p.length >= 4 ? s.replaceAll(p, '•••') : s.split('\n').map((x) => (/^\s*- .*: /.test(x) && (x.endsWith(`: ${p}`) || x.endsWith(`: ${JSON.stringify(p)}`)) ? `${x.slice(0, x.lastIndexOf(': '))}: •••` : x)).join('\n');
    return s;
  };
  const content = r.content.map((x) => (x.type === 'text' ? { ...x, text: clean(String(x.text ?? '')).trim() } : x));
  return { ...r, content: content.some((x) => x.type !== 'text' || (x as { text: string }).text) ? content : [{ type: 'text', text: 'Done. Call browser_snapshot to see the page as it is now.' }] };
}

// ---------- installing ----------

const CLI = join(PROGRAM, 'node_modules/@playwright/mcp/cli.js');
function installed() {
  try { return (JSON.parse(readFileSync(join(PROGRAM, 'node_modules/@playwright/mcp/package.json'), 'utf8')) as { version?: string }).version === VERSION && existsSync(join(PROGRAM, 'done')); } catch { return false; }
}
async function install() {
  rmSync(PROGRAM, { recursive: true, force: true });
  mkdirSync(PROGRAM, { recursive: true, mode: 0o700 });
  for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(SHIPPED, f), join(PROGRAM, f));
  const beside = join(dirname(process.execPath), 'npm');
  const r = await runProgram(process.env.LAZYWHALE_NPM || (existsSync(beside) ? beside : 'npm'), ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: PROGRAM, timeoutMs: 5 * 60_000, env: { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' } });
  if (r.code !== 0) throw new Error(tr('localTools.itCouldNotBe', { why: cut((r.stderr || r.stdout).split('\n').filter((x) => /npm error (?!code|path|A complete)/.test(x)).at(0)?.replace('npm error ', '') ?? r.stderr, 300) }));
  writeFileSync(join(PROGRAM, 'done'), '');
}

export const chrome: Preset = {
  id: 'chrome', name: 'Chrome', about: () => tr('localTools.chromeAbout'),
  key: { where: 'env', name: TOKEN },
  keyStep: () => ({ text: tr('localTools.chromeKey'), button: tr('localTools.chromeKeyOpen') }),
  readKey: (t) => new RegExp(`^(?:.*${TOKEN}["']?\\s*[=:]\\s*)?["']?([\\w-]{20,200})["']?[\\s,}]*$`, 's').exec(t.trim())?.[1] ?? null,
  installed, install,
  step() {
    if (!app()) return { id: 'app', text: tr('localTools.chromeIsNotInstalled'), link: 'https://www.google.com/chrome/', button: tr('localTools.getChrome') };
    if (!profiles().has) return { id: 'extension', text: tr('localTools.addTheExtension'), button: tr('localTools.openTheExtensions') };
    return null;
  },
  async open(what) {
    const p = profiles();
    if (!app()) throw new Error(tr('localTools.chromeIsNotInstalled'));
    if (what === 'extension') await openIn(p.last, STORE); else await openIn(p.has ?? p.last, `chrome-extension://${EXT}/manage.html`);
  },
  /**
   * The program would start a Chrome that does not run with the key on its command line, where `ps` shows it for as long as
   * Chrome runs. So it is started here first; the program then only hands its page to it.
   */
  async before() {
    if (!app() || running()) return;
    await openIn(profiles().has ?? profiles().last, null);
    for (let i = 0; i < 100 && !running(); i++) await new Promise((r) => setTimeout(r, 100));
    if (!running()) throw new Error('Chrome is not running and could not be started.');
    await new Promise((r) => setTimeout(r, 1500));
  },
  launch(task, folder) {
    const p = profiles(), name = task ? `LazyWhale Task-${task.replace(/\D/g, '')}` : 'LazyWhale';
    mkdirSync(join(folder, 'out'), { recursive: true, mode: 0o700 });
    return {
      command: process.execPath, env: {},
      args: [CLI, '--extension', ...(app() ? ['--executable-path', app()!] : []), '--user-data-dir', dataOf(), ...(p.has ? ['--profile-dir-name', p.has] : []),
        '--session-name', name, '--background', '--resume-session', '--no-webmcp', '--snapshot-mode', 'none', '--codegen', 'none', '--ignore-roots', '--output-dir', join(folder, 'out')],
    };
  },
  adapt, judge, run,
  async test(c) { const r = await c.call('browser_tabs', { action: 'list' }); if (r.isError) throw new Error(r.text.replace(/^### Error\n/, '')); },
  problem(t) {
    if (/Extension not found/i.test(t)) return tr('localTools.theExtensionIsNot');
    if (/extension did not connect|extension token/i.test(t)) return tr('localTools.chromeDidNotAnswer');
    return null;
  },
};
