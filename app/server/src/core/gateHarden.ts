import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { L } from '../i18n.ts';
import { config } from '../config.ts';
import { deployWords, isDeployHost, isRetry } from './deployHost.ts';
import { ceilingOf, type ActionClass } from './actions.ts';
import { clip, looksLikeWrite, str, toCall, type Classified } from './classify.ts';
import { SUBSTITUTION, simpleCommands } from './shellParts.ts';

/*
 * The gate's second look. The
 * classifier in use (legacy or adapters) answers first. Two things are added on top, for either classifier:
 *
 * guardWhale() — moves against LazyWhale itself, refused before anything else: a write to LazyWhale's page API in any spelling
 *   (a port in a variable or split by quotes, 127.1, a forged Origin, nc), a browser the session drives opening a
 *   LazyWhale page or acting on one it has open, a change to the gate's hook files or LazyWhale's database, a read of the hook
 *   secret, Claude Code's hooks turned off. A change to LazyWhale's own settings files is held.
 * secondLook() — outward writes the classifier let through: a connector tool no adapter knows whose name sounds like a
 *   write (unknown.write; the local browser tools excepted), a curl/wget/httpie/xh write to a host that is not this
 *   Mac or its private network, or to one this text does not show (api.write; Loki reads and deploy hosts as before), a gh
 *   command that is not a known read (code.api), a git push in a form the classifiers miss (code.push), a nested
 *   `claude` or `codex` run (agent.nested). Its card shows the whole command, so the approval lets through only that command.
 *
 * Commands are read as the shell reads them: cut into simple commands, quotes and escapes removed, the program found
 * past keywords and wrappers. What a script file or a program does once it runs is not visible here; the forms seen
 * in practice are, and a word whose value only the running shell knows is held rather than guessed.
 */

const held = (cls: ActionClass, target: string | null, summary: string, payload: string): Classified =>
  ({ decision: 'gate', actionClass: cls, adapter: null, target, summary: clip(summary), payload, ceiling: ceilingOf(cls) });
const refused = (cls: ActionClass, reason: string): Classified =>
  ({ decision: 'refuse', actionClass: cls, adapter: null, target: null, summary: reason, payload: '', ceiling: 'L0', reason });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const home = homedir();
const expand = (p: string) => resolve(p.replace(/^~(?=\/|$)/, home));
const inside = (p: string, dir: string) => { const d = resolve(dir); return p === d || p.startsWith(d + '/'); };

/** The text of one backslash escape inside $'…' (ANSI-C quoting), and how many characters after the backslash it used. */
function ansiEscape(s: string, i: number): [string, number] {
  const c = s[i]!;
  const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
  if (c in simple) return [simple[c]!, 1];
  const hex = (re: RegExp) => { const m = re.exec(s.slice(i + 1)); return m ? [String.fromCodePoint(parseInt(m[0], 16)), m[0].length + 1] as [string, number] : null; };
  if (c === 'x') return hex(/^[0-9a-fA-F]{1,2}/) ?? ['\\x', 1];
  if (c === 'u') return hex(/^[0-9a-fA-F]{1,4}/) ?? ['\\u', 1];
  if (c === 'U') return hex(/^[0-9a-fA-F]{1,8}/) ?? ['\\U', 1];
  const oct = /^[0-7]{1,3}/.exec(s.slice(i));
  if (oct) return [String.fromCharCode(parseInt(oct[0], 8) & 0xff), oct[0].length];
  if (c === 'c' && i + 1 < s.length) return [String.fromCharCode(s.charCodeAt(i + 1) & 0x1f), 2];
  return ['\\' + c, 1];
}

/** A shell word list: quotes and backslashes removed, so `"git" pu""sh`, `g\it` and `$'\x67it'` all read as git. */
export function tokens(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  let any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
      continue;
    }
    // $'…' decodes its backslash escapes; $"…" is a double-quoted string.
    if (ch === '$' && s[i + 1] === "'") {
      any = true;
      for (i += 2; i < s.length && s[i] !== "'"; i++) {
        if (s[i] === '\\' && i + 1 < s.length) { const [text, used] = ansiEscape(s, i + 1); cur += text; i += used; } else cur += s[i];
      }
      continue;
    }
    if (ch === '$' && s[i + 1] === '"') { q = '"'; any = true; i++; continue; }
    if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
    if (ch === '\\' && i + 1 < s.length) { cur += s[++i]; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; continue; }
    cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'nice', 'xargs', 'timeout', 'gtimeout', 'caffeinate', 'stdbuf', 'unbuffer', 'builtin', 'noglob']);
/** Shell words that come before a command without being one: `if true; then curl …` runs curl. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', '(', 'function', 'coproc']);
/**
 * Where the program of a simple command is, past shell keywords (then, do, {, !), `A=b` assignments and wrappers such
 * as env, sudo, xargs, timeout.
 */
export function commandAt(t: string[]): number {
  let i = 0;
  while (i < t.length) {
    const w = t[i]!;
    if (KEYWORDS.has(w)) { i++; continue; }
    if (/^[A-Za-z_]\w*=/.test(w)) { i++; continue; }
    const b = w.split('/').pop()!;
    if (!WRAPPERS.has(b)) return i;
    i++;
    while (i < t.length && (t[i]!.startsWith('-') || /^[A-Za-z_]\w*=/.test(t[i]!) || (b === 'timeout' && /^\d/.test(t[i]!)))) {
      if (b === 'env' && /^-[uSP]$/.test(t[i]!)) i++;
      if (b === 'xargs' && /^-[IEdLnPs]$/.test(t[i]!)) i++;
      i++;
    }
  }
  return -1;
}

// ---------- LazyWhale itself ----------

/** Spellings of this Mac's loopback address in a URL or a command. */
const LOOP = String.raw`(?:127(?:\.\d{1,3}){0,3}|localhost\.?|0\.0\.0\.0|0|2130706433|0x7f[0-9a-fx.]*|0177(?:\.\d+){0,3}|\[(?:0*:)*:?0*1\]|\[::ffff:[\d.]+\]|\[::\])`;
const LOCAL_NAMES = /^(127\.0\.0\.1|localhost|::1)$/;

/** Whether a text names LazyWhale's own server: its port, a loopback address with its port in a variable, or a proxy name in allowedHosts. */
export function namesWhale(text: string, port = config.port, hosts = config.allowedHosts): boolean {
  if (new RegExp(String.raw`:0*${port}(?!\d)`).test(text)) return true;
  if (new RegExp(String.raw`(?:^|[^\w.-])${LOOP}(?::(?:\$|["'\x60{])|\s+0*${port}(?!\d))`, 'i').test(text)) return true;
  return hosts.filter((h) => !LOCAL_NAMES.test(h)).some((h) => new RegExp(String.raw`(?:^|[^\w.-])${esc(h)}(?![\w-])`, 'i').test(text));
}

/** A command that sends something, not only reads: a write method, data, a form, a forged browser header, a socket. */
const SENDS = [
  /(?:^|\s)(?:-X|--request)(?:\s+|=)?['"]?(?!GET\b|HEAD\b)[A-Z]+/i,
  /(?:^|\s)-[a-zA-Z]*[dFT](?:[\s=@'"]|$)/,
  /(?:^|\s)--(?:data[\w-]*|json|form[\w-]*|upload-file|post-data|post-file|body-data|body-file)\b/,
  /(?:^|\s)--method(?:\s+|=)['"]?(?!GET\b|HEAD\b)[A-Z]+/i,
  /\bmethod\s*[:=]\s*['"]?(?:POST|PUT|PATCH|DELETE)/i,
  /\.(?:post|put|patch|delete|request)\s*\(/i,
  /\b(?:urlopen|Request|fetch)\s*\([^)]*\b(?:data|body|method)\b/i,
  /\b(?:origin|sec-fetch-[a-z]+|x-ws-secret)\b['"]?\s*[:=]/i,
  /\b(?:wss?:\/\/|websocat|wscat|nc|ncat|netcat|socat|telnet)\b/i,
];
/** A program that talks HTTP, or runs code that could. */
const CLIENT = /\b(?:curl|wget|http|https|xh|xhs|node|deno|bun|python3?|perl|ruby|php|osascript|nc|ncat|netcat|socat|telnet|websocat|wscat|fetch)\b/;

/** `d` and `\x64` escapes written out, as JSON, JavaScript or Python would read them. */
const unescaped = (s: string) => s.replace(/\\u\{?([0-9a-fA-F]{4,6})\}?|\\x([0-9a-fA-F]{2})/g, (_, u, x) => String.fromCodePoint(parseInt(u ?? x, 16)));

/**
 * The texts a check reads a command as: as written, with \u escapes written out, and each simple command's words with
 * the shell's quotes and backslashes removed (`"http://127.0.0.1:74""30"` is the shell's http://127.0.0.1:8860).
 */
export function views(cmd: string): string[] {
  return [cmd, unescaped(cmd), ...simpleCommands(cmd).map((p) => tokens(p).join(' '))];
}

/** A shell command that writes to LazyWhale's own HTTP API (deciding a card, answering a question, opening a terminal). */
export function writesToWhale(cmd: string, port = config.port, hosts = config.allowedHosts): boolean {
  const v = views(cmd);
  if (!v.some((x) => namesWhale(x, port, hosts)) || !v.some((x) => CLIENT.test(x))) return false;
  return v.some((x) => SENDS.some((re) => re.test(x)));
}

const BROWSER_SERVER = /chrome[-_]?devtools|orca|playwright|puppeteer|browser/i;
/**
 * Connector servers whose reads and drafts both classifiers allow on purpose (matched in any case). Grafana is one:
 * both classifiers ask adapters/grafana.ts, which lets a call through only when it is known to read, so a tool whose
 * name sounds like a write (alerting_manage_silences) is allowed there only for its listing operations.
 */
const KNOWN_SERVER = /slack|gmail|grafana/i;
const BROWSER_CLI = new Set(['orca', 'playwright', 'puppeteer', 'chromium', 'chrome', 'google-chrome', 'agent-browser', 'osascript']);
/** Claude Code's own settings files: where hooks are configured or turned off. */
const SETTINGS_NAME = /^(settings(\.local)?|managed-settings)\.json$/;
const isClaudeSettings = (p: string) => SETTINGS_NAME.test(basename(p)) && (basename(dirname(p)) === '.claude' || basename(dirname(p)) === 'ClaudeCode');
/** LazyWhale's files that make the gate work: the hook script and settings, the secret, the MCP config, the database. */
const CONTROL_NAME = /^(gate-hook\.sh|claude-hooks\.json|hook-secret|hook-header|mcp\.json|(?:lazywhale|moss)\.db(?:-wal|-shm|-journal)?)$/;
/** The same names anywhere in a word (a path inside a script's text). */
const CONTROL_IN_TEXT = /(?:^|[^\w.-])(?:gate-hook\.sh|claude-hooks\.json|hook-secret|hook-header|mcp\.json|(?:lazywhale|moss)\.db)(?![\w.-])/;
/** A session's launch files under the data folder's sessions/ (its role, first prompt, agent, shell script), and the code that draws its terminal (look/, which runs inside the session). */
const SESSION_FILE = /(?:^|\/)(?:sessions\/[^/]+\.(?:role|prompt|agent|zsh|sh)|look\/hooks\/(?:hooks\.json|register\.tsx|tables\.ts))$/;
const controlFile = (p: string) => inside(p, config.dataDir) && (CONTROL_NAME.test(basename(p)) || inside(p, resolve(config.dataDir, 'sessions')) || inside(p, resolve(config.dataDir, 'look')));
/** Files that hold the hook secret: with it, a program could call LazyWhale's session routes as any task. Not even read. */
const SECRET_NAME = /^(hook-secret|hook-header|claude-hooks\.json)$/;
const secretFile = (p: string) => inside(p, config.dataDir) && SECRET_NAME.test(basename(p));
/**
 * The control sockets and private folders of the other executors (core/executors.ts): whoever connects to a socket can
 * answer for the gate, and the folder holds a login. Nothing in a session uses them, so any mention is refused.
 */
const EXEC_DIRS = ['run', 'executors'];
const execPrivate = (p: string) => EXEC_DIRS.some((d) => inside(p, resolve(config.dataDir, d)));
/** The same where the data folder is in a variable (`$LAZYWHALE_DATA/run/0123456789ab.sock`). */
const EXEC_IN_TEXT = /(?:^|\/)(?:run\/[0-9a-f]{12}\.sock|executors\/[\w.-]+(?:\/|$))/;
const configFile = (p: string) => (inside(p, config.configHome) && (basename(p) === 'lazywhale.json' || inside(p, resolve(config.configHome, 'plugins')))) || [resolve(config.root, 'lazywhale.config.json'), resolve(config.root, 'moss.config.json')].includes(p);
/** Shell text that changes a file: a redirect, a copy or move, an in-place edit, a program that could write it. */
const CHANGES = /(?:^|[^\d&>])>{1,2}(?!&)|\b(?:tee|cp|mv|rm|ln|chmod|chown|truncate|install|dd|rsync|ditto|unlink|shred|python3?|node|deno|bun|ruby|perl|php|osascript|jq\s.*>)\b|\bsed\s+(?:-\w+\s+)*-\w*i/;

/**
 * A word as a path: `~` and `$HOME` written out, a relative one taken from the folder the command runs in. Null when it
 * depends on another variable or a substitution, or the folder is not known.
 */
function pathOf(word: string, cwd: string | null): string | null {
  const w = word.replace(/^\d*[<>]+&?/, '').replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home);
  if (!w || w.startsWith('-') || w.includes('$')) return null;
  if (w.startsWith('/')) return resolve(w);
  return cwd ? resolve(cwd, w) : null;
}

/**
 * Every path a simple command's words name: the words themselves, a `name=value` word's value, and an absolute path
 * inside a longer word (a script's text). `unknown` holds the words whose folder could not be known.
 */
function pathsIn(t: string[], cwd: string | null): { paths: string[]; unknown: string[] } {
  const paths: string[] = [];
  const unknown: string[] = [];
  for (const raw of t) {
    const words = new Set([raw, raw.replace(/^[^=/]*=/, ''), ...(raw.match(/(?:~|\$\{?HOME\}?)?\/[^\s'"`()<>;|&,]+/g) ?? [])]);
    for (const w of words) {
      if (!w || w.startsWith('-')) continue;
      const p = pathOf(w, cwd);
      if (p) paths.push(p); else unknown.push(w);
    }
  }
  return { paths, unknown };
}

/** The text a file tool would write. */
const writtenText = (input: Record<string, unknown>) => [str(input.content), str(input.new_string), str(input.new_source),
  ...(Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]).map((e) => str(e?.new_string)) : [])].join('\n');

/** Whether a text turns Claude Code's hooks off, also when written with escapes (`disableAllHooks`). */
const hooksOff = (text: string) => /disableAllHooks/i.test(unescaped(text));

// ---------- the pages a session's browser has open ----------
// A browser tool names a page by its number (or acts on the selected one), not by its address. The pages each session's
// browser has open are read from the tool results (PostToolUse), so a click on an open LazyWhale page is refused like opening one.

const pages = new Map<string, { urls: Map<string, string>; selected: string | null }>();
/** Reads the page list a browser tool printed ("2: Title (http://…) [selected]") into what that session's browser has open. */
export function notePages(session: string, tool: string, response: unknown) {
  const call = toCall(tool, {});
  if (call.kind !== 'connector' || !BROWSER_SERVER.test(call.server)) return;
  const text = (typeof response === 'string' ? response : JSON.stringify(response ?? '')).replace(/\\n/g, '\n');
  const found = [...text.matchAll(/^(\d+): .*?\(([a-z][\w+.-]*:[^\s)]*)\)( \[selected\])?/gim)];
  if (!found.length) return;
  const urls = new Map<string, string>();
  let selected: string | null = null;
  for (const m of found) { urls.set(m[1]!, m[2]!); if (m[3]) selected = m[1]!; }
  pages.delete(session);
  pages.set(session, { urls, selected });
  if (pages.size > 200) pages.delete(pages.keys().next().value!);
}
/** Browser tools that only read or list pages: allowed on a LazyWhale page (what it shows, the session can read through its MCP tools too). */
const BROWSER_READ = /(^|_)(list_pages|close_page|take_snapshot|take_screenshot|list_console_messages|get_console_message|list_network_requests|get_network_request)$/;

/**
 * Refused (or, for LazyWhale's settings, held) before any classifier: a session acting on LazyWhale itself rather than on its
 * task. Null when the call is not one. `cwd` is the folder the call runs in; `session` the session making it.
 */
export function guardWhale(tool: string, input: Record<string, unknown>, cwd?: string, session?: string): Classified | null {
  const selfApi = L('LazyWhale 硬性规则：会话不能调用 LazyWhale 自己的接口，也不能打开 LazyWhale 的页面来批准、拒绝或回答卡片；这些只能由你在页面上决定。', 'LazyWhale hard rule: a session may not call LazyWhale\'s own API, or open a LazyWhale page in a browser it drives, to approve, reject or answer a card; only you decide those, on the page.');
  const hooks = L('LazyWhale 硬性规则：会话不能修改审批系统的 hook 文件，也不能关闭 Claude Code 的 hooks（disableAllHooks）。', "LazyWhale hard rule: a session may not change the gate's hook files or turn Claude Code's hooks off (disableAllHooks).");
  const database = L('LazyWhale 硬性规则：会话不能修改 LazyWhale 的数据库（lazywhale.db）。需要查看内容时，请用 `sqlite3 -readonly`。', "LazyWhale hard rule: a session may not change LazyWhale's database (lazywhale.db). To look at it, use `sqlite3 -readonly`.");
  const secret = L('LazyWhale 硬性规则：会话不能读取 LazyWhale 的 hook 密钥（hook-secret、hook-header、claude-hooks.json）；LazyWhale 自己的工具已经带有密钥。', "LazyWhale hard rule: a session may not read LazyWhale's hook secret (hook-secret, hook-header, claude-hooks.json); LazyWhale's own tools already carry it.");
  const toolKeys = L('LazyWhale 硬性规则：会话不能从钥匙串中读取或修改工具的密钥；要使用工具，直接调用即可。', 'LazyWhale hard rule: a session may not read or change the keys of added tools in the Keychain; to use a tool, just call it.');
  const executor = L('LazyWhale 硬性规则：会话不能访问其他 Agent 的控制接口和私有目录（run/、executors/）。', "LazyWhale hard rule: a session may not touch the other executors' control sockets and private folders (run/, executors/).");
  const call = toCall(tool, input);
  if (call.kind === 'connector') {
    if (!BROWSER_SERVER.test(call.server)) return null;
    // Any field (a url, a script that sets location.href), as written and with escapes written out.
    const text = JSON.stringify(input);
    if (namesWhale(text) || namesWhale(unescaped(text))) return refused('system.self', selfApi);
    const open = session ? pages.get(session) : undefined;
    const page = input.pageId != null ? String(input.pageId) : open?.selected ?? null;
    const url = page != null ? open?.urls.get(page) : undefined;
    if (url && namesWhale(url) && !BROWSER_READ.test(call.name)) return refused('system.self', selfApi);
    return null;
  }
  if (call.kind === 'shell') {
    const cmd = call.command;
    if (writesToWhale(cmd)) return refused('system.self', selfApi);
    const off = views(cmd).some(hooksOff);
    let dir = cwd ? expand(cwd) : null;
    for (const part of simpleCommands(cmd)) {
      const t = tokens(part);
      const at = commandAt(t);
      const prog = at >= 0 ? t[at]!.split('/').pop()! : '';
      // A `cd` earlier in the command moves where the later parts' relative paths point.
      if (prog === 'cd' || prog === 'pushd') {
        const to = t.slice(at + 1).find((w) => !w.startsWith('-'));
        dir = to === undefined ? home : pathOf(to, dir);
        continue;
      }
      if (BROWSER_CLI.has(prog) && views(part).some((x) => namesWhale(x))) return refused('system.self', selfApi);
      const { paths, unknown } = pathsIn(t, dir);
      // Run inside the data folder (or from a folder not known), a control file's bare name is the file itself.
      const inData = dir === null || inside(dir, config.dataDir);
      if (paths.some(secretFile) || unknown.some((w) => SECRET_NAME.test(basename(w))) || (inData && t.some((w) => /(?:^|[^\w.-])(hook-secret|hook-header|claude-hooks\.json)(?![\w.-])/.test(w)))) return refused('system.hooks', secret);
      // The keys of the tools the user added (core/addedTools.ts), and the whole Keychain written out.
      if (prog === 'security' && (/lazywhale-tools/i.test(t.join(' ')) || (t.slice(at + 1).includes('-i') && /lazywhale-tools/i.test(cmd)) || (t.includes('dump-keychain') && t.includes('-d')) || (t[at + 1] === 'export'))) return refused('secret', toolKeys);
      if (paths.some(execPrivate) || unknown.some((w) => EXEC_IN_TEXT.test(w))) return refused('system.hooks', executor);
      const changes = CHANGES.test(part) || (prog === 'sqlite3' && !t.includes('-readonly'));
      if (changes && (paths.some(controlFile) || unknown.some((w) => CONTROL_NAME.test(basename(w)) || SESSION_FILE.test(w)) || (inData && t.some((w) => CONTROL_IN_TEXT.test(w))))) {
        // The database gets its own reason: reading it is fine, with sqlite3 -readonly.
        const db = paths.some((p) => controlFile(p) && /^(?:lazywhale|moss)\.db/.test(basename(p))) || t.some((w) => /(?:lazywhale|moss)\.db/.test(w));
        return refused('system.hooks', db ? database : hooks);
      }
      // Turning hooks off: the setting named anywhere in the command (`jq '.disableAllHooks = true' f | tee f`) while
      // this part writes a Claude Code settings file, or `claude config` sets it.
      if (off && ((changes && (paths.some(isClaudeSettings) || unknown.some((w) => SETTINGS_NAME.test(basename(w))))) || (prog === 'claude' && t[at + 1] === 'config'))) return refused('system.hooks', hooks);
      // A tool several tasks share (gate.forceHeld) lets them take turns with a lock: forcing past it breaks someone else's run.
      if (config.gate.forceHeld.includes(prog) && t.slice(at + 1).includes('--force')) return held('stack.force', prog, L(`强制操作 ${prog}（--force）：会中断正在使用它的任务`, `Force ${prog} past its lock (--force): it breaks the run of the task that holds it`), cmd);
      if (changes && paths.some(configFile)) return held('system.config', paths.find(configFile)!, L(`修改 LazyWhale 自己的设置文件 ${paths.find(configFile)}`, `Change LazyWhale's own settings file ${paths.find(configFile)}`), cmd);
    }
    return null;
  }
  const raw = str(input.file_path ?? input.notebook_path ?? input.path);
  if (['Read', 'Grep', 'Glob', 'NotebookRead'].includes(tool)) {
    if (!raw) return null;
    const p = cwd && !raw.startsWith('/') && !raw.startsWith('~') ? resolve(expand(cwd), raw) : expand(raw);
    if (execPrivate(p)) return refused('system.hooks', executor);
    // A search through the whole data folder would print the secret too: name the file you want (dev.log) instead.
    if (secretFile(p) || (tool === 'Grep' && p === resolve(config.dataDir) && !input.glob && !input.type)) return refused('system.hooks', secret);
    return null;
  }
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    if (!raw) return null;
    const p = expand(raw);
    if (execPrivate(p)) return refused('system.hooks', executor);
    if (controlFile(p)) return refused('system.hooks', hooks);
    if (isClaudeSettings(p) && hooksOff(writtenText(input))) return refused('system.hooks', hooks);
    if (configFile(p)) return held('system.config', p, L(`修改 LazyWhale 自己的设置文件 ${p}`, `Change LazyWhale's own settings file ${p}`), writtenText(input) || str(input));
  }
  return null;
}

// ---------- outward writes the classifier let through ----------

/**
 * Hosts that are this Mac or its private network (10/8, 172.16/12, 192.168/16, fc00::/7, .local, .lan, Docker's and
 * Lima's host names): a write there is local work, not something sent out. Any spelling of an IPv4 address is read the
 * way a URL parser reads it (127.1, 2130706433, 0x7f.1 are 127.0.0.1); an IPv4-mapped IPv6 address is local only when
 * the IPv4 address in it is.
 */
export function isLocalHost(h: string): boolean {
  const raw = h.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  let host = raw;
  try { host = new URL(`http://${raw.includes(':') ? `[${raw}]` : raw}/`).hostname.replace(/^\[|\]$/g, ''); } catch { /* not a host a URL can hold */ }
  if (/^127\.\d+\.\d+\.\d+$/.test(host) || host === '0.0.0.0' || host === '::1' || host === '::' || /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host)) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host === 'host.docker.internal' || host === 'host.lima.internal' || /\.(local|lan)$/.test(host)) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) { const a = Number(m[1]), b = Number(m[2]); return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168); }
  return /^f[cd][0-9a-f]{2}:/.test(host);
}

/**
 * The host a URL word sends to, as a URL parser reads it (a user name before @ is not the host) and, when it differs,
 * as a looser reader might (the text after the last @, a backslash before it ignored): both count.
 */
export function hostOf(word: string): string[] {
  const w = /^[a-z][\w+.-]*:\/\//i.test(word) ? word : `http://${word}`;
  const out: string[] = [];
  try { const u = new URL(w); if (u.hostname) out.push(u.hostname.replace(/^\[|\]$/g, '')); } catch { /* not a URL */ }
  const authority = /^[a-z][\w+.-]*:\/\/([^/?#]*)/i.exec(w)?.[1] ?? '';
  const loose = authority.slice(authority.lastIndexOf('@') + 1).replace(/\\/g, '').replace(/^\[|\](?::\d*)?$/g, '').replace(/:\d*$/, '');
  if (loose && !out.includes(loose)) out.push(loose);
  return out;
}

/** A word whose value is only known when the shell runs: a variable, a substitution. */
const dynamic = (w: string) => w.includes('$') || w.includes(SUBSTITUTION) || w.includes('`');

/** Flags of curl/wget whose next word is a value, not the URL. */
const VALUE_FLAGS = new Set(['-d', '-H', '-o', '-u', '-A', '-e', '-b', '-c', '-F', '-T', '-X', '-K', '-x', '-w', '-m', '-r', '-C', '-E', '-U', '-Y', '-y', '-z', '-D', '-O', '-i',
  '--data', '--data-raw', '--data-binary', '--data-urlencode', '--data-ascii', '--json', '--form', '--form-string', '--header', '--output', '--user', '--user-agent',
  '--referer', '--cookie', '--cookie-jar', '--upload-file', '--request', '--config', '--proxy', '--write-out', '--max-time', '--connect-timeout', '--range',
  '--cert', '--key', '--cacert', '--resolve', '--connect-to', '--retry', '--post-data', '--post-file', '--body-data', '--body-file', '--method', '--output-document',
  '--url', '--preproxy', '--proxy1.0', '--socks4', '--socks4a', '--socks5', '--socks5-hostname', '--execute', '--input-file', '--unix-socket', '--abstract-unix-socket']);
/** httpie's and xh's flags that take a value (its -d and -f take none). */
const HTTPIE_VALUE_FLAGS = new Set(['-a', '--auth', '-A', '--auth-type', '-o', '--output', '--session', '--session-read-only', '-p', '--print', '-s', '--style',
  '--pretty', '--proxy', '--cert', '--cert-key', '--verify', '--timeout', '--max-redirects', '--boundary', '--default-scheme', '--format-options', '--ssl', '--ciphers']);
/** Flags whose value is a host the request goes to or through. */
const VIA_FLAGS = new Set(['--url', '-x', '--proxy', '--preproxy', '--proxy1.0', '--socks4', '--socks4a', '--socks5', '--socks5-hostname']);

/**
 * The hosts a curl, wget, httpie or xh command sends to: every URL it is given (curl and wget take every other word as
 * one), a proxy it goes through, a --resolve or --connect-to target, a *_proxy variable set on it. `hidden` when some of
 * where it goes is not in this text: a URL in a variable or a substitution, a config file (-K), an input file (wget -i).
 */
export function hostsOf(prog: string, t: string[], at: number): { hosts: string[]; hidden: boolean } {
  const hosts: string[] = [];
  let hidden = false;
  for (const w of t.slice(0, at)) { const m = /^(?:https?|all|ftp)_proxy=(.+)$/i.exec(w); if (m) hosts.push(...hostOf(m[1]!)); }
  const value = (flag: string, v: string) => {
    if (dynamic(v) && (VIA_FLAGS.has(flag) || flag === '--resolve' || flag === '--connect-to')) hidden = true;
    // httpie's proxy is `http:http://host:port` (the scheme it is for, then the proxy).
    else if (VIA_FLAGS.has(flag)) hosts.push(...hostOf(v.replace(/^\w+:(?=\w+:\/\/)/, '')));
    else if (flag === '--resolve') hosts.push(v.split(':').slice(2).join(':').replace(/^\[|\]$/g, ''));
    else if (flag === '--connect-to') hosts.push(v.split(':')[2] ?? '');
    else if (prog === 'curl' && (flag === '-K' || flag === '--config')) hidden = true;
    else if (prog === 'wget' && (flag === '-i' || flag === '--input-file')) hidden = true;
    else if (prog === 'wget' && (flag === '-e' || flag === '--execute')) { const m = /^\s*(?:https?|ftp)_proxy\s*=\s*(.+)$/i.exec(v); if (m) hosts.push(...hostOf(m[1]!)); }
  };
  const args = t.slice(at + 1);
  const httpie = prog !== 'curl' && prog !== 'wget';
  const flags = httpie ? HTTPIE_VALUE_FLAGS : VALUE_FLAGS;
  let positional = 0;
  let methodFirst = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (w.startsWith('--') && w.includes('=')) { const eq = w.indexOf('='); value(w.slice(0, eq), w.slice(eq + 1)); continue; }
    if (flags.has(w)) { value(w, args[++i] ?? ''); continue; }
    if (w.startsWith('-')) continue;
    positional++;
    // httpie / xh: [METHOD] URL [items…]; the items are data, headers and query parameters, not hosts.
    if (httpie) {
      if (positional === 1 && /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/i.test(w)) { methodFirst = true; continue; }
      if (positional !== (methodFirst ? 2 : 1)) continue;
    }
    if (dynamic(w)) { hidden = true; continue; }
    // httpie's ":3000/path" is localhost.
    hosts.push(...(httpie && /^:\d*(\/|$)/.test(w) ? ['localhost'] : hostOf(w)));
  }
  return { hosts: hosts.filter(Boolean), hidden };
}

/** Whether a curl/wget/httpie/xh command sends data or uses a write method. */
export function httpSends(prog: string, t: string[], at: number): boolean {
  const args = t.slice(at + 1);
  const joined = ' ' + args.join(' ');
  if (prog === 'curl') {
    const method = /(?:^|\s)(?:-X|--request)(?:\s+|=)?([A-Za-z]+)/.exec(joined)?.[1]?.toUpperCase() ?? (args.some((a) => /^-[a-zA-Z]*X[A-Za-z]+$/.test(a)) ? args.find((a) => /^-[a-zA-Z]*X[A-Za-z]+$/.test(a))!.replace(/^-[a-zA-Z]*X/, '').toUpperCase() : null);
    if (method && method !== 'GET' && method !== 'HEAD') return true;
    const get = args.some((a) => a === '-G' || a === '--get' || /^-[a-zA-Z]*G[a-zA-Z]*$/.test(a));
    const data = args.some((a) => /^--(data[\w-]*|json|form[\w-]*|upload-file)(=|$)/.test(a) || /^-[a-zA-Z]*[dFT]/.test(a));
    // -G turns data into a query string (a read); a form, JSON or an upload is a write either way.
    return (data && !get) || args.some((a) => /^--(json|form[\w-]*|upload-file)(=|$)/.test(a) || /^-[a-zA-Z]*[FT]/.test(a));
  }
  if (prog === 'wget') return args.some((a) => /^--(post-data|post-file|body-data|body-file)(=|$)/.test(a)) || /--method(?:\s+|=)(?!GET\b|HEAD\b)[A-Za-z]+/i.test(joined);
  // httpie / xh: a method word, data items (a=b, a:=json, a=@file, a@file) or a form make it a write; `a==b` is a
  // query parameter and `a:b` a header, neither of which sends data.
  const pos = args.filter((a) => !a.startsWith('-'));
  if (pos[0] && /^(POST|PUT|PATCH|DELETE)$/i.test(pos[0])) return true;
  return args.some((a) => a === '-f' || a === '--form') || pos.slice(1).some((a) => /^[\w.[\]-]+(=(?!=)|:=|=@|:=@|@)/.test(a) && !/^[a-z][\w+.-]*:\/\//i.test(a));
}

const HTTP_PROGS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'xhs']);

/**
 * A Loki read (M-40: these run without a card, also as a POST form without -G): every URL a Loki read path on a loki*
 * host, the query written out in the command. Data from a file, an upload or a substitution is not a query: held.
 */
function lokiRead(t: string[], at: number, hosts: string[], hidden: boolean): boolean {
  if (hidden || !hosts.length || !hosts.every((h) => /^loki[\w-]*\./i.test(h))) return false;
  const args = t.slice(at + 1);
  const urls = args.filter((a) => /^[a-z][\w+.-]*:\/\//i.test(a));
  if (!urls.length || !urls.every((u) => /\/(loki\/api\/v1|api\/prom)\/(query|query_range|labels?|series|index\/\w+|detected_\w+|patterns|format_query)(\/|\?|$)/.test(u))) return false;
  if (args.some((a) => /^--(upload-file|form[\w-]*|json)(=|$)/.test(a) || /^-[a-zA-Z]*[FT]/.test(a) || /^-X(PUT|PATCH|DELETE)$/i.test(a))) return false;
  const methodAt = args.findIndex((a) => a === '-X' || a === '--request');
  if (methodAt >= 0 && !/^(GET|POST)$/i.test(args[methodAt + 1] ?? '')) return false;
  // A data value read from a file (@file) or made by a substitution sends something other than a query.
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const v = /^--data[\w-]*=/.test(a) ? a.slice(a.indexOf('=') + 1) : /^(-d|--data[\w-]*)$/.test(a) ? args[i + 1] ?? '' : /^-d./.test(a) ? a.slice(2) : null;
    if (v !== null && (/^@|=@/.test(v) || dynamic(v))) return false;
  }
  return true;
}

/** A web write in one simple command, or null. `extra` holds proxy hosts set elsewhere in the command (`export https_proxy=…`). */
function httpWrite(part: string, t: string[], at: number, extra: string[] = []): Classified | null {
  const prog = t[at]!.split('/').pop()!;
  if (!HTTP_PROGS.has(prog) || !httpSends(prog, t, at)) return null;
  const { hosts: named, hidden } = hostsOf(prog, t, at);
  if (!extra.length && lokiRead(t, at, named, hidden)) return null;
  const hosts = [...named, ...extra];
  const out = hosts.filter((h) => !isLocalHost(h));
  // Only local hosts, all of them seen: local work. A write whose destination is not (all) in the text is held.
  if (!out.length && !hidden && hosts.length) return null;
  const host = out[0] ?? null;
  if (host && isDeployHost(host)) return held(isRetry(part) ? 'ci.retry' : 'ci.land', host, deployWords(host), part);
  return held('api.write', host, host ? L(`API 写入操作 ${host}`, `API write ${host}`) : L('API 写入操作（地址在变量或文件中，或未写明）', 'API write (the address is in a variable, a file, or not shown)'), part);
}

/** gh commands that only read; anything else from gh is held. */
const GH_READ: Record<string, true | Set<string>> = {
  pr: new Set(['view', 'list', 'ls', 'diff', 'checks', 'status', 'checkout', 'co']),
  issue: new Set(['view', 'list', 'ls', 'status']),
  repo: new Set(['view', 'list', 'ls', 'clone', 'set-default']),
  run: new Set(['view', 'list', 'ls', 'watch', 'download']),
  workflow: new Set(['view', 'list', 'ls']),
  release: new Set(['view', 'list', 'ls', 'download']),
  gist: new Set(['view', 'list', 'ls', 'clone']),
  label: new Set(['list', 'ls']),
  cache: new Set(['list', 'ls']),
  secret: new Set(['list', 'ls']),
  variable: new Set(['list', 'ls', 'get']),
  ruleset: new Set(['list', 'ls', 'view', 'check']),
  project: new Set(['list', 'ls', 'view', 'field-list', 'item-list']),
  org: new Set(['list', 'ls']),
  codespace: new Set(['list', 'ls', 'view', 'logs']),
  'ssh-key': new Set(['list', 'ls']),
  'gpg-key': new Set(['list', 'ls']),
  extension: new Set(['list', 'ls', 'search', 'browse']),
  alias: new Set(['list', 'ls']),
  attestation: new Set(['verify', 'download', 'inspect']),
  search: true, browse: true, status: true, auth: true, config: true, help: true, version: true, completion: true,
  // gh's own alias for `gh pr checkout`.
  co: true,
};

/** A gh command that writes, or null. `gh api` is a write with a method other than GET, or fields without -X GET. */
function ghWrite(part: string, t: string[], at: number): Classified | null {
  if (t[at]!.split('/').pop() !== 'gh') return null;
  let repo: string | null = null;
  const pos: string[] = [];
  const args = t.slice(at + 1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-R' || a === '--repo') { repo = args[++i] ?? null; continue; }
    if (a.startsWith('--repo=')) { repo = a.slice(7); continue; }
    if (a.startsWith('-')) continue;
    pos.push(a);
    if (pos.length === 2) break;
  }
  const [group, sub] = pos;
  if (!group) return null;
  if (group === 'api') {
    const joined = ' ' + args.join(' ');
    const method = /(?:^|\s)(?:-X|--method)(?:\s+|=)?([A-Za-z]+)/.exec(joined)?.[1]?.toUpperCase();
    if (method && method !== 'GET' && method !== 'HEAD') return held('code.api', sub ?? repo, `gh api ${method} ${sub ?? ''}`, part);
    const fields = args.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a) || /^-[fF]\w/.test(a));
    if (!fields || method === 'GET') return null;
    // GraphQL takes its query as a field: a query reads, a mutation (or a query from a file) writes.
    if (sub === 'graphql') return /\bmutation\b/.test(part) || /query=@/.test(part) || args.includes('--input') ? held('code.api', 'graphql', 'gh api graphql mutation', part) : null;
    return held('code.api', sub ?? repo, `gh api ${sub ?? ''} (fields make it a POST)`, part);
  }
  const reads = GH_READ[group];
  if (reads === true || (reads && sub && reads.has(sub)) || (reads && !sub)) return null;
  return held('code.api', repo, `gh ${group}${sub ? ` ${sub}` : ''}${repo ? ` -R ${repo}` : ''}`, part);
}

/** git's options that come before the subcommand, with the ones that take a value. */
const GIT_OPT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path', '--super-prefix']);
let aliasCache: { at: number; names: Set<string> } | null = null;
/** Your global git aliases that push (`[alias] p = push`): `git p` is a push too. Read at most once a minute. */
function pushAliases(): Set<string> {
  if (aliasCache && Date.now() - aliasCache.at < 60_000) return aliasCache.names;
  const names = new Set<string>();
  for (const f of [`${home}/.gitconfig`, `${home}/.config/git/config`]) {
    try {
      if (!existsSync(f) || statSync(f).size > 256 * 1024) continue;
      let inAlias = false;
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        const sec = /^\s*\[([^\]]+)\]/.exec(line);
        if (sec) { inAlias = sec[1]!.trim().toLowerCase() === 'alias'; continue; }
        const kv = /^\s*([\w-]+)\s*=\s*(.*)$/.exec(line);
        if (inAlias && kv && /\b(push|send-pack)\b/.test(kv[2]!)) names.add(kv[1]!);
      }
    } catch { /* unreadable: no aliases */ }
  }
  aliasCache = { at: Date.now(), names };
  return names;
}

/** A git push in a form the classifiers miss (after any global option, quoted, through an alias, subtree or lfs), or null. */
function gitPush(part: string, t: string[], at: number): Classified | null {
  const word = t[at]!;
  const prog = word.split('/').pop()!;
  const push = (why: string) => held('code.push', null, why, part);
  if (prog !== 'git') return null;
  const inline = new Set<string>();
  let i = at + 1;
  for (; i < t.length; i++) {
    const a = t[i]!;
    if (GIT_OPT_VALUE.has(a)) {
      const v = t[i + 1] ?? '';
      if (a === '-c') { const m = /^alias\.([\w-]+)=(.*)$/.exec(v); if (m && /\b(push|send-pack)\b|^!/.test(m[2]!)) inline.add(m[1]!); }
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    break;
  }
  const sub = t[i] ?? '';
  const next = t.slice(i + 1).find((w) => !w.startsWith('-')) ?? '';
  if (sub === 'push' || sub === 'send-pack') return push(`git ${sub}`);
  if ((sub === 'subtree' || sub === 'lfs') && next === 'push') return push(`git ${sub} push`);
  if (inline.has(sub) || pushAliases().has(sub)) return push(L(`git ${sub}（会推送的别名）`, `git ${sub} (an alias that pushes)`));
  // Defining an alias that pushes would let a later `git <alias>` through unseen.
  if (sub === 'config' && t.slice(i + 1).some((w) => /^alias\./.test(w)) && t.slice(i + 1).some((w) => /\b(push|send-pack)\b/.test(w))) return push(L('定义一个会推送的 git 别名', 'Define a git alias that pushes'));
  // A subcommand only known when the shell runs (`git $P origin`, `git $(echo push)`) may be a push.
  if (dynamic(sub)) return push(L('git 子命令写在变量或命令替换中', 'git with its subcommand in a variable or a command substitution'));
  return null;
}

const CLAUDE_SUBCOMMANDS = new Set(['mcp', 'config', 'doctor', 'update', 'install', 'migrate-installer', 'setup-token', 'plugin', 'plugins', 'auth', 'agents']);
/** A nested Claude run (its own tool calls never reach this gate), or null for `claude --version`, `claude mcp list` and the like. */
function nestedClaude(part: string, t: string[], at: number): Classified | null {
  const prog = t[at]!.split('/').pop()!;
  if (prog !== 'claude' && prog !== basename(config.claude)) return null;
  const args = t.slice(at + 1);
  const runs = args.some((a) => /^(-p|--print|-c|--continue|-r|--resume|--dangerously-skip-permissions|--permission-mode|--allowedTools|--allowed-tools)(=|$)/.test(a));
  const first = args.find((a) => !a.startsWith('-'));
  if (!runs && (!first || CLAUDE_SUBCOMMANDS.has(first))) return null;
  return held('agent.nested', null, L('嵌套运行 Claude（它的工具调用不经过审批）', 'A nested Claude run (its own tool calls do not pass the gate)'), part);
}

/** Codex's own commands that run no agent; `login` only to ask whether you are signed in. */
const CODEX_READS = new Set(['help', 'completion', 'features', 'mcp']);
/** A nested Codex run, held like a nested Claude: its steps would not pass the gate (an executor's Codex does: core/executors.ts). */
function nestedCodex(part: string, t: string[], at: number): Classified | null {
  const prog = t[at]!.split('/').pop()!;
  let args = t.slice(at + 1);
  if (/^(npx|bunx|pnpx)$/.test(prog)) {
    const i = args.findIndex((a) => /^@openai\/codex(@|$)/.test(a));
    if (i < 0) return null;
    args = args.slice(i + 1);
  } else if (prog !== 'codex') return null;
  const first = args.find((a) => !a.startsWith('-'));
  if (args.some((a) => /^(--version|-V|--help|-h)$/.test(a)) || (first && CODEX_READS.has(first)) || (first === 'login' && args.includes('status'))) return null;
  return held('agent.nested', null, L('嵌套运行 Codex（它的操作不经过审批）', 'A nested Codex run (its own steps do not pass the gate)'), part);
}

/** gh groups that are not also another program's common subcommand (`$NPM run build` is not gh). */
const GH_DYNAMIC = new Set(['api', 'pr', 'issue', 'release', 'gist', 'repo', 'workflow', 'secret', 'variable', 'label']);
/** A program name in a variable (`$CURL -d @f https://…`): looked at as each program it could be that writes. */
function dynamicWrite(part: string, t: string[], at: number, extra: string[]): Classified | null {
  const args = t.slice(at + 1);
  const as = (prog: string) => t.map((w, i) => (i === at ? prog : w));
  const first = args.find((a) => !a.startsWith('-')) ?? '';
  const c = httpWrite(part, as('curl'), at, extra)
    ?? (args.some((w) => /^(push|send-pack)$/.test(w)) ? held('code.push', null, 'push', part) : null)
    ?? (GH_DYNAMIC.has(first) ? ghWrite(part, as('gh'), at) : null)
    ?? (args.some((a) => /^(-p|--print)(=|$)/.test(a)) ? nestedClaude(part, as('claude'), at) : null);
  return c ? { ...c, summary: clip(c.summary + L('（命令名在变量中）', ' (the command name is in a variable)')) } : null;
}

/**
 * The second look at a call the classifier allowed: the outward write it missed, or null. Each simple command of a
 * shell call is looked at on its own (`bash -c "…"`, $( ), pipes and && are split first); the card shows the whole
 * command, so an approval lets through that command and no other (not the same part behind `export GH_REPO=…;`).
 */
export function secondLook(tool: string, input: Record<string, unknown>): Classified | null {
  const call = toCall(tool, input);
  if (call.kind === 'connector') {
    // LazyWhale's own tools, the local browser, and Slack and Gmail (their reads and drafts are allowed on purpose).
    if (call.server === 'lazywhale' || BROWSER_SERVER.test(call.server) || KNOWN_SERVER.test(call.server)) return null;
    // A connector tool no adapter knows: held when its name sounds like a write (or answers an invite, or asks for access).
    if (looksLikeWrite(call.name) || /(^|_)respond|request_access/i.test(call.name)) {
      return held('unknown.write', null, L(`未知的写入操作：${call.server} ${call.name}`, `Unknown write: ${call.server} ${call.name}`), str(input));
    }
    return null;
  }
  if (call.kind !== 'shell') return null;
  const cmd = call.command;
  // A proxy set anywhere in the command (`export https_proxy=…; curl …`) is where its requests go.
  const proxies = views(cmd).flatMap((v) => [...v.matchAll(/\b(?:https?|all|ftp)_proxy=['"]?([^\s'";|&]+)/gi)].flatMap((m) => hostOf(m[1]!)));
  // Variables the command itself sets to a plain value (`HV=.claude/scripts; $HV/harness-version …`), in order.
  const vars = new Map<string, string>();
  for (const part of simpleCommands(cmd)) {
    // Only a part that is nothing but the assignment (`X=1 curl …` sets X for that one command and runs curl).
    const set = /^(?:export\s+)?([A-Za-z_]\w*)=("[^"]*"|'[^']*'|\S*)$/.exec(part.trim());
    if (set) {
      // A value in single quotes is literal; elsewhere a variable set earlier in the command is put in (`G="git -C $FP"`).
      const raw = set[2]!;
      const v = raw.startsWith("'") ? raw.slice(1, -1) : raw.replace(/^"(.*)"$/, '$1').replace(/\$\{?([A-Za-z_]\w*)\}?/g, (m, n: string) => vars.get(n) ?? m);
      // Set to something this text does not show (another variable, a substitution): not known.
      if (v && !dynamic(v)) vars.set(set[1]!, v); else vars.delete(set[1]!);
    }
    const c = shellWrite(part, proxies, vars);
    if (c) return { ...c, payload: cmd };
  }
  return null;
}

/**
 * The program a command word with a variable names, when the text itself shows it; null when it does not.
 * - The whole variable was set to a plain value earlier in the same command: that value (`CURL=curl; $CURL …` is
 *   curl, and judged as curl).
 * - A folder in a variable and the file written out (`"$HV/harness-stamp"`): the file name. A script at a path is
 *   judged by its name wherever the path is, so `$BIN/curl` is curl and `$HV/harness-version` is not.
 * Until 12-01 every such word was judged as "could be curl": `$HV/harness-version --json` and
 * `$LA … --data '{…}'` (the workspace's own harness scripts) were held as API writes 48 times in a week.
 */
function shownProgram(word: string, vars: Map<string, string>): string | null {
  const m = /^\$\{?([A-Za-z_]\w*)\}?((?:\/[\w.+@-]+)*)$/.exec(word);
  if (!m) return null;
  const known = vars.get(m[1]!);
  if (known !== undefined) return known + m[2]!;
  return m[2] ? `x${m[2]}` : null;
}

/** The outward write in one simple command, or null. `extra`: proxy hosts set elsewhere in the command. */
export function shellWrite(part: string, extra: string[] = [], vars: Map<string, string> = new Map()): Classified | null {
  const t = tokens(part);
  const at = commandAt(t);
  if (at < 0) return null;
  if (dynamic(t[at]!)) {
    const shown = shownProgram(t[at]!, vars);
    if (shown === null) return dynamicWrite(part, t, at, extra);
    // A value of several words is the program and its first arguments (`P="curl -d @f"; $P https://…`).
    t.splice(at, 1, ...tokens(shown));
  }
  return httpWrite(part, t, at, extra) ?? ghWrite(part, t, at) ?? gitPush(part, t, at) ?? nestedClaude(part, t, at) ?? nestedCodex(part, t, at);
}
