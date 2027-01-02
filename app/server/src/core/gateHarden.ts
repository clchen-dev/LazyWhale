import { deployWords, isDeployHost, isRetry } from './deployHost.ts';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { tr } from '../i18n.ts';
import { config } from '../config.ts';
import { remoteNames } from './remote.ts';
import { ceilingOf, type ActionClass } from './actions.ts';
import { BROWSER_SERVER, clip, looksLikeWrite, str, toCall, type Classified } from './classify.ts';
import { TEXTS, startsNothing, writtenAndRun } from './executed.ts';
import { ghApi, ghCall, ghMerges, httpMerges } from './ghWords.ts';
import { SUBSTITUTION, commandAt, inlineScripts, innerShell, programOf, runnerAt, simpleCommands, tokens } from './shellParts.ts';

/*
 * The gate's second look (; docs/SECURITY-UPGRADE.md S02–S06, R1–R11). The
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
export { commandAt, tokens } from './shellParts.ts';
const home = homedir();
const expand = (p: string) => resolve(p.replace(/^~(?=\/|$)/, home));
const inside = (p: string, dir: string) => { const d = resolve(dir); return p === d || p.startsWith(d + '/'); };

// ---------- LazyWhale itself ----------

/** Spellings of this Mac's loopback address in a URL or a command. */
const LOOP = String.raw`(?:127(?:\.\d{1,3}){0,3}|localhost\.?|0\.0\.0\.0|0|2130706433|0x7f[0-9a-fx.]*|0177(?:\.\d+){0,3}|\[(?:0*:)*:?0*1\]|\[::ffff:[\d.]+\]|\[::\])`;
const LOCAL_NAMES = /^(127\.0\.0\.1|localhost|::1)$/;

/** LazyWhale's other ports: the one sandboxed agents use (core/modelPort.ts). */
export const otherPorts = new Set<number>();
/** The names it has in the user's private network (core/remote.ts). One of a single word ("mac") counts only where it is an address. */
const namesRemote = (text: string) => remoteNames().some((h) => (h.includes('.') ? new RegExp(String.raw`(?:^|[^\w.-])${esc(h)}(?![\w-])`, 'i') : new RegExp(String.raw`//(?:[^/\s@]*@)?${esc(h)}(?![\w.-])|(?:^|[^\w.-])${esc(h)}(?::\d+)?/(?:api|ws)\b`, 'i')).test(text));
/** Whether a text names LazyWhale's own server: its port, a loopback address with its port in a variable, or a proxy name in allowedHosts. */
export function namesWhale(text: string, port = config.port, hosts = config.allowedHosts): boolean {
  if (port === config.port && [...otherPorts].some((p) => namesWhale(text, p, []))) return true;
  if (port === config.port && namesRemote(text)) return true;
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
 * the shell's quotes and backslashes removed (`"http://127.0.0.1:74""30"` is the shell's http://127.0.0.1:7430).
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
 * answer for the gate, and the folder holds a login. `tools` holds the programs of the local tools (localTools.ts), which
 * act in the user's own browser. Nothing in a session uses them, so any mention is refused.
 */
const EXEC_DIRS = ['run', 'executors', 'tools'];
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
  const selfApi = tr('gateHarden.lazywhaleHardRuleA');
  const hooks = tr('gateHarden.lazywhaleHardRuleASession');
  const database = tr('gateHarden.lazywhaleHardRuleASessionMay');
  const secret = tr('gateHarden.lazywhaleHardRuleASessionMayNot');
  const toolKeys = tr('gateHarden.lazywhaleHardRuleASessionMayNotRead');
  const executor = tr('gateHarden.lazywhaleHardRuleASessionMayNotTouch');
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
      // Sharing LazyWhale's port with other devices, or with the internet (funnel), is the user's switch.
      if (/^tailscale$/i.test(prog) && /\b(?:serve|funnel)\b/.test(part) && views(part).some((x) => namesWhale(x) || new RegExp(String.raw`(?:^|[\s:=])0*${config.port}(?!\d)`).test(x))) return refused('system.self', selfApi);
      const { paths, unknown } = pathsIn(t, dir);
      // Run inside the data folder (or from a folder not known), a control file's bare name is the file itself.
      const inData = dir === null || inside(dir, config.dataDir);
      if (paths.some(secretFile) || unknown.some((w) => SECRET_NAME.test(basename(w))) || (inData && t.some((w) => /(?:^|[^\w.-])(hook-secret|hook-header|claude-hooks\.json)(?![\w.-])/.test(w)))) return refused('system.hooks', secret);
      // The keys of the tools the user added (core/addedTools.ts), and the whole Keychain written out.
      if (prog === 'security' && (/lazywhale-tools/i.test(t.join(' ')) || (t.slice(at + 1).includes('-i') && /lazywhale-tools/i.test(cmd)) || (t.includes('dump-keychain') && t.includes('-d')) || (t[at + 1] === 'export'))) return refused('secret', toolKeys);
      // A program gets its key in its environment, and `ps` would show that of every one (-E, or an e in the old form without a dash).
      if (prog === 'ps' && t.slice(at + 1).some((w, i) => /^-[A-Za-z]*E/.test(w) || (i === 0 && /^[A-Za-z]*e[A-Za-z]*$/.test(w)))) return refused('system.hooks', toolKeys);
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
      if (config.gate.forceHeld.includes(prog) && t.slice(at + 1).includes('--force')) return held('stack.force', prog, tr('gateHarden.forcePastItsLock', { prog }), cmd);
      if (changes && paths.some(configFile)) return held('system.config', paths.find(configFile)!, tr('gateHarden.changeLazywhalesOwnSettings', { paths: paths.find(configFile) }), cmd);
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
    if (configFile(p)) return held('system.config', p, tr('gateHarden.changeLazywhalesOwnSettingsFile', { path: p }), writtenText(input) || str(input));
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
  if (httpMerges(t.slice(at + 1))) return refused('code.merge', tr('common.lazywhaleHardRuleNever'));
  const { hosts: named, hidden } = hostsOf(prog, t, at);
  if (!extra.length && lokiRead(t, at, named, hidden)) return null;
  const hosts = [...named, ...extra];
  const out = hosts.filter((h) => !isLocalHost(h));
  // Only local hosts, all of them seen: local work. A write whose destination is not (all) in the text is held.
  if (!out.length && !hidden && hosts.length) return null;
  const host = out[0] ?? null;
  if (host && isDeployHost(host)) return held(isRetry(part) ? 'ci.retry' : 'ci.land', host, deployWords(host), part);
  return held('api.write', host, host ? tr('common.apiWrite', { host }) : tr('gateHarden.apiWriteTheAddress'), part);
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

/** A file a command names, for the query or body it holds; null when it cannot be read from here. */
const fileText = (cwd: string | undefined) => (file: string): string | null => {
  try {
    const path = resolve(cwd ?? '/', file.replace(/^~(?=\/)/, home));
    return statSync(path).isFile() && statSync(path).size <= 1024 * 1024 ? readFileSync(path, 'utf8') : null;
  } catch { return null; }
};
/**
 * A gh command that writes, or null. `gh api` is a write with a method other than GET, or fields without -X GET. One
 * that merges a PR is refused in every spelling: the command, the API address, the GraphQL mutation.
 */
function ghWrite(part: string, t: string[], at: number, cwd?: string): Classified | null {
  const call = ghCall(t, at);
  if (!call) return null;
  if (ghMerges(call, fileText(cwd))) return refused('code.merge', tr('common.lazywhaleHardRuleNever'));
  const { group } = call;
  const args = [...call.early, ...call.args];
  const r = args.findIndex((a) => /^(?:-R|--repo(?:=|$))/.test(a));
  const repo = r < 0 ? null : (/^(?:-R|--repo=)(.+)$/.exec(args[r]!)?.[1] ?? args[r + 1] ?? null);
  const sub = group === 'api' ? ghApi(call)!.path || undefined : call.sub || undefined;
  if (group === 'api') {
    const joined = ' ' + args.join(' ');
    const method = /(?:^|\s)(?:-X|--method)(?:\s+|=)?([A-Za-z]+)/.exec(joined)?.[1]?.toUpperCase();
    if (method && method !== 'GET' && method !== 'HEAD') return held('code.api', sub ?? repo, `gh api ${method} ${sub ?? ''}`, part);
    const fields = args.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a) || /^-[fF]\w/.test(a));
    if (!fields || method === 'GET') return null;
    // GraphQL takes its query as a field: only a query written out in the command is known to read.
    if (sub && /^\/?graphql\/?$/.test(sub)) {
      const query = args.map((a) => /^(?:-[fF]|--(?:raw-)?field=)?query=([\s\S]*)$/.exec(a)?.[1]).find((q) => q !== undefined);
      const reads = query !== undefined && /^\s*(?:query\b|\{|fragment\b|#)/.test(query) && !query.includes(SUBSTITUTION) && !/\bmutation\b/.test(part) && !args.some((a) => /^--input(=|$)/.test(a));
      return reads ? null : held('code.api', 'graphql', 'gh api graphql', part);
    }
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
  if (sub === 'send-email' || (sub === 'svn' && next === 'dcommit') || (sub === 'p4' && next === 'submit')) return held('api.write', null, part, part);
  if ((sub === 'subtree' || sub === 'lfs') && next === 'push') return push(`git ${sub} push`);
  if (inline.has(sub) || pushAliases().has(sub)) return push(tr('gateHarden.gitAnAliasThat', { sub }));
  // Defining an alias that pushes would let a later `git <alias>` through unseen.
  if (sub === 'config' && t.slice(i + 1).some((w) => /^alias\./.test(w)) && t.slice(i + 1).some((w) => /\b(push|send-pack)\b/.test(w))) return push(tr('gateHarden.defineAGitAlias'));
  // A subcommand only known when the shell runs (`git $P origin`, `git $(echo push)`) may be a push.
  if (dynamic(sub)) return push(tr('gateHarden.gitWithItsSubcommand'));
  return null;
}

const CLAUDE_SUBCOMMANDS = new Set(['mcp', 'config', 'doctor', 'update', 'install', 'migrate-installer', 'setup-token', 'plugin', 'plugins', 'auth', 'agents']);
/** A nested Claude run (its own tool calls never reach this gate), or null for `claude --version`, `claude mcp list` and the like. */
function nestedClaude(part: string, t: string[], at: number): Classified | null {
  const prog = programOf(t[at]!);
  if (prog !== 'claude' && prog !== basename(config.claude)) return null;
  const args = t.slice(at + 1);
  const runs = args.some((a) => /^(-p|--print|-c|--continue|-r|--resume|--dangerously-skip-permissions|--permission-mode|--allowedTools|--allowed-tools)(=|$)/.test(a));
  const first = args.find((a) => !a.startsWith('-'));
  if (!runs && (!first || CLAUDE_SUBCOMMANDS.has(first))) return null;
  return held('agent.nested', null, tr('gateHarden.aNestedClaudeRun'), part);
}

/** Codex's own commands that run no agent; `login` only to ask whether you are signed in. */
const CODEX_READS = new Set(['help', 'completion', 'features', 'mcp']);
/** A nested Codex run, held like a nested Claude: its steps would not pass the gate (an executor's Codex does: core/executors.ts). */
function nestedCodex(part: string, t: string[], at: number): Classified | null {
  const prog = programOf(t[at]!);
  let args = t.slice(at + 1);
  if (/^(npx|bunx|pnpx)$/.test(prog)) {
    const i = args.findIndex((a) => /^@openai\/codex(@|$)/.test(a));
    if (i < 0) return null;
    args = args.slice(i + 1);
  } else if (prog !== 'codex') return null;
  const first = args.find((a) => !a.startsWith('-'));
  if (args.some((a) => /^(--version|-V|--help|-h)$/.test(a)) || (first && CODEX_READS.has(first)) || (first === 'login' && args.includes('status'))) return null;
  return held('agent.nested', null, tr('gateHarden.aNestedCodexRun'), part);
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
  return c ? { ...c, summary: clip(c.summary + tr('gateHarden.theCommandNameIs')) } : null;
}

const quoted = (w: string) => (/^[\w./:@%+=,-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);
/** A command's words that are neither options nor the values of the options listed. */
const positionals = (args: string[], values = '') => {
  const v = new Set(values.split(' '));
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) { if (v.has(args[i]!)) i++; else if (!args[i]!.startsWith('-') && !/^\d*[<>]/.test(args[i]!)) out.push(args[i]!); }
  return out;
};
/** `host:path`, `user@host:path` or `rsync://host/…`: the host; null for a local path. */
const remoteHost = (w: string): string | null => /^(?:rsync|scp|sftp):\/\/(?:[^/@]*@)?([^/:]+)/.exec(w)?.[1] ?? /^(?:[^/:@\s]+@)?(\[[^\]]+\]|[^/:\s]+):/.exec(w)?.[1] ?? null;

/**
 * Programs whose whole work is with a service, and what of theirs only reads (matched on their words without options);
 * anything else they are asked is held.
 */
const SERVICE: Record<string, { reads: RegExp; values?: string; bare?: true }> = {
  glab: { reads: /^(?:(?:mr|issue|repo|release|ci|pipeline|label|snippet|variable|schedule|incident) (?:view|list|ls|diff|checkout|status|get|trace|lint|clone|search|download)|auth|config|version|help|completion|check-update)\b/, values: '-R --repo' },
  terraform: { reads: /^(?:init|plan|validate|fmt|show|output|version|providers|graph|console|get|test|help|workspace (?:list|show|select|new)|state (?:list|show|pull))\b/ },
  pulumi: { reads: /^(?:preview|version|whoami|logs|about|help|stack (?:ls|output|graph)|config get)\b/ },
  vercel: { reads: /^(?:ls|list|inspect|logs|whoami|dev|login|link|pull|build|help|env (?:ls|pull))\b/, bare: true },
  netlify: { reads: /^(?:status|dev|build|login|link|logs|help|sites:list|env:list)\b/ },
  fly: { reads: /^(?:status|logs|version|auth|ps|help|apps list|config (?:show|validate))\b/ },
  wrangler: { reads: /^(?:dev|tail|whoami|login|init|types|docs|help|\w+ (?:list|info))\b/ },
  firebase: { reads: /^(?:login|use|emulators:\w+|serve|help|projects:list|apps:list)\b/ },
  heroku: { reads: /^(?:logs|ps|apps|config|login|auth:\w+|help|releases|status|info)$/ },
  surge: { reads: /^(?:list|whoami|help)\b/, bare: true },
  helm: { reads: /^(?:list|ls|status|template|lint|show|get|history|search|version|repo|dependency|env|help|pull|create|package)\b/ },
  'ansible-playbook': { reads: /^$/ },
  twine: { reads: /^check\b/ },
  stripe: { reads: /^(?:login|listen|logs|help|version|status|\w+ (?:list|retrieve))\b/ },
  grpcurl: { reads: /\b(?:list|describe)\b/, values: '-H -d -import-path -proto -cacert -cert -key' },
  rclone: { reads: /^(?:ls\w*|cat|check|size|tree|about|config|version|help|listremotes|md5sum|sha1sum|hashsum)\b/ },
  'semantic-release': { reads: /^$/, bare: true }, np: { reads: /^$/, bare: true },
  mail: { reads: /^$/ }, mailx: { reads: /^$/ }, sendmail: { reads: /^$/, bare: true }, mutt: { reads: /^$/ }, msmtp: { reads: /^$/, bare: true }, swaks: { reads: /^$/, bare: true },
  shortcuts: { reads: /^(?:list|view|help)\b/ },
};
Object.assign(SERVICE, { tofu: SERVICE.terraform, hub: SERVICE.glab, tea: SERVICE.glab, flyctl: SERVICE.fly, ntl: SERVICE.netlify });

/** Words with which a package is published, or what is published changed, by package manager. */
const PUBLISH: Record<string, RegExp> = {
  npm: /^(?:publish|unpublish|deprecate|star|unstar|access (?!list|get)|dist-tag (?:add|rm)|owner (?:add|rm)|token (?:create|revoke)|team (?!ls))/, pnpm: /^(?:-r )?(?:publish|unpublish|deprecate)\b/,
  yarn: /^(?:npm )?(?:publish|tag add)\b/, bun: /^publish\b/, uv: /^publish\b/, poetry: /^publish\b/, hatch: /^publish\b/, flit: /^publish\b/, pdm: /^publish\b/,
  cargo: /^(?:publish|yank|owner)\b/, gem: /^(?:push|yank|owner)\b/, lerna: /^publish\b/, changeset: /^publish\b/, vsce: /^(?:publish|unpublish)\b/, ovsx: /^publish\b/,
  mvn: /(?:^|\s)(?:\S*:)?deploy\s/, mvnw: /(?:^|\s)(?:\S*:)?deploy\s/, gradle: /(?:^|[\s:])publish(?!\w*ToMavenLocal)\w*/, gradlew: /(?:^|[\s:])publish(?!\w*ToMavenLocal)\w*/,
  hg: /^push\b/, svn: /^(?:commit|ci|import|copy|delete|mkdir) /, jj: /^git push\b/, goreleaser: /^release\b/,
};
/** Other agents that run on their own: their steps do not pass this gate. */
const AGENTS = /^(?:opencode|gemini|grok|aider|cursor-agent|amp|goose|crush)$/;
const AWS_READ = /^(?:describe|get|list|head|ls|wait|help|presign|batch-get|search|lookup|tail|filter|query|scan|select|start-query|login|logout|configure|export|decode|validate|simulate|estimate|admin-get)/;
const CLOUD_READ = new Set(['list', 'describe', 'show', 'get', 'get-value', 'read', 'ls', 'cat', 'stat', 'du', 'hash', 'logs', 'tail', 'help', 'version', 'info', 'config', 'auth', 'components', 'login', 'logout', 'account', 'find', 'interactive', 'head']);

/**
 * A machine ssh, scp or rsync may reach with no card: a private address, or a name you listed in `gate.ownHosts`. A
 * listed name counts only as ~/.ssh/config has it: not with another settings file, a jump, or a host or proxy given in
 * the command, which could lead elsewhere.
 */
function ownMachine(host: string, args: string[]): boolean {
  if (isLocalHost(host)) return true;
  if (!config.gate.ownHosts.includes(host.toLowerCase())) return false;
  // Up to the word with the host: what follows an ssh host is the command run there.
  const at = args.findIndex((a) => !a.startsWith('-') && new RegExp(`(?:^|@|//)${esc(host)}(?:$|[:/])`, 'i').test(a));
  return !args.slice(0, at < 0 ? undefined : at).some((a) => /^-[46AaCfGgKkMNnqsTtVvXxYyprBO]*[FJSe]|^--rsh/.test(a) || /hostname|proxy|command/i.test(a));
}

/** Programs that send something out by what they are for: copies to another machine, releases, cloud writes, mail. */
function sender(part: string, t: string[], at: number): Classified | null {
  const prog = programOf(t[at]!);
  const args = t.slice(at + 1);
  const out = (host: string | null, cls: ActionClass = 'api.write') => held(cls, host, part, part);
  // bash's own network files.
  const dev = /\/dev\/(?:tcp|udp)\/([^/\s]+)\//.exec(t.join(' '));
  if (dev && !isLocalHost(dev[1]!) && /[<>]\s*["']?\/dev\/(?:tcp|udp)/.test(part)) return out(dev[1]!);
  if (args.some((a) => /^(?:--help|--version|--dry-run|--dryrun)$/.test(a))) return null;
  switch (prog) {
    case 'scp': case 'rsync': {
      const pos = positionals(args, prog === 'scp' ? '-c -D -F -i -J -l -o -P -S -X' : '-e --rsh -f --filter --exclude --include --exclude-from --include-from --files-from --rsync-path --password-file --port --bwlimit --timeout --max-size --min-size --link-dest --compare-dest --copy-dest --partial-dir -T --temp-dir --log-file --out-format -B -M --chmod --chown --suffix --backup-dir --info --debug');
      const last = pos.at(-1) ?? '';
      const far = pos.map(remoteHost).filter((h): h is string => h !== null);
      // From another machine to this one.
      if (pos.length > 1 && remoteHost(pos[0]!) !== null && remoteHost(last) === null && !(prog === 'scp' && dynamic(last))) return null;
      if (!far.length) return prog === 'scp' && dynamic(last) ? out(null) : null;
      return far.every((h) => !dynamic(h) && ownMachine(h, args)) ? null : out(far[0]!);
    }
    case 'ssh': case 'sftp': case 'ftp': case 'lftp': case 'mosh': {
      const pos = positionals(args, '-b -B -c -D -E -e -F -I -i -J -L -l -m -O -o -p -P -Q -R -S -s -u -W -w');
      const host = pos[0]?.replace(/^\w+:\/\//, '').replace(/^.*@/, '').replace(/[:/].*$/, '') ?? null;
      if (!host || args.some((a) => /^-[GVQ]$/.test(a)) || (!dynamic(host) && ownMachine(host, args))) return null;
      // `ssh -T git@github.com` only says who you are there.
      if (prog === 'ssh' && pos.length === 1 && /^git@/.test(pos[0]!)) return null;
      return { ...out(host), summary: clip(tr('gateHarden.aCommandOnAnother', { host })) };
    }
    case 'nc': case 'ncat': case 'netcat': case 'telnet': case 'websocat': case 'wscat': case 'socat': {
      if (args.some((a) => /^-\w*[zlh]/.test(a))) return null;
      const words = positionals(args, '-p -s -w -i -x -X -H -c').flatMap((w) => prog === 'socat' ? [...w.matchAll(/(?:TCP|UDP|OPENSSL|SSL)\d?(?:-CONNECT)?:([^:,]+)/gi)].map((m) => m[1]!) : [hostOf(w)[0] ?? w]);
      const host = prog === 'socat' ? words.find((h) => !isLocalHost(h)) : words[0];
      return host && (dynamic(host) || !isLocalHost(host)) ? out(host) : null;
    }
    case 'docker': case 'podman': case 'nerdctl': case 'buildah': case 'skopeo': case 'crane': case 'oras': {
      const pos = positionals(args, '-f --file -t --tag -H --host --context --config --platform');
      const first = pos[0] ?? '';
      const push = first === 'push' || (/^(?:image|manifest|compose|buildx|plugin)$/.test(first) && pos[1] === 'push')
        || (/^(?:build|buildx)$/.test(first) && args.some((a) => /^--push$|type=registry|push=true/.test(a)))
        || (/^(?:skopeo|crane|oras)$/.test(prog) && /^(?:copy|sync|delete|append|mutate|tag|cp)$/.test(first));
      if (!push) return null;
      const image = pos.at(-1)!;
      return /^(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(image) ? null : out(image);
    }
    case 'aws': {
      const pos = positionals(args, '--profile --region --output --endpoint-url --query --color --cli-connect-timeout --cli-read-timeout --ca-bundle');
      const [service, op] = pos;
      const end = args.includes('--endpoint-url') ? args[args.indexOf('--endpoint-url') + 1] : undefined;
      if (!service || !op || /^(?:configure|sso|help|history)$/.test(service) || (end && hostOf(end).every(isLocalHost))) return null;
      // From S3 to this Mac is a download.
      if (service === 's3' && /^(?:cp|sync)$/.test(op)) return pos.length > 3 && /^s3:/.test(pos[2]!) && !/^s3:/.test(pos[3]!) && !dynamic(pos[3]!) ? null : out(pos[3] ?? 's3');
      return AWS_READ.test(op) ? null : out(`aws ${service}`);
    }
    case 'gsutil': case 's3cmd': case 's5cmd': case 'gcloud': case 'az': case 'bq': case 'azcopy': {
      const pos = positionals(args, '--project --account --format --profile --region --zone -c --config');
      if (!pos.length) return null;
      const cp = pos.findIndex((w) => /^(?:cp|copy|rsync|sync)$/.test(w));
      if (cp >= 0 && pos.length > cp + 2) {
        const far = (w: string) => /^(?:gs|s3|https?):/.test(w), to = pos.at(-1)!;
        return far(pos[cp + 1]!) && !far(to) && !dynamic(to) ? null : out(to);
      }
      if (prog === 'bq' && pos[0] === 'query') return /^\s*(?:select|with)\b/i.test(pos[1] ?? '') && !/\b(?:insert|update|delete|merge|create|drop|alter)\b/i.test(pos[1]!) ? null : out('bq');
      return pos.some((w) => CLOUD_READ.has(w)) ? null : out(prog);
    }
  }
  if (AGENTS.test(prog)) {
    const first = args.find((a) => !a.startsWith('-'));
    return args.some((a) => /^(?:-h|-v|-V)$/.test(a)) || /^(?:help|models|auth|login|logout|upgrade|completion|mcp|stats|session|providers)$/.test(first ?? '') ? null
      : held('agent.nested', null, tr('gateHarden.aNestedAgentRun', { name: prog }), part);
  }
  if (Object.hasOwn(PUBLISH, prog)) return PUBLISH[prog]!.test(positionals(args, '--prefix -C --cwd --dir -w --workspace --filter -F -f -pl -p -P -T --registry --tag --access').join(' ') + ' ') ? out(null) : null;
  if (Object.hasOwn(SERVICE, prog)) {
    const s = SERVICE[prog]!;
    const pos = positionals(args, s.values);
    const words = pos.join(' ');
    if (!args.length && !s.bare) return null;
    if (/^(?:mail|mailx|mutt)$/.test(prog) && !words) return null;
    if (prog === 'grpcurl' && pos[0] && isLocalHost(pos[0].replace(/:\d+$/, ''))) return null;
    return words && s.reads.test(words) ? null : out(null);
  }
  return null;
}

/** Calls in a script's code (its texts taken out) that send something over the network. */
const SCRIPT_SENDS = [
  /\.(?:post|put|patch|delete)\s*\(/i,
  /\b(?:post_form|postForm|HTTP\.post|Net::HTTP::(?:Post|Put|Patch|Delete)|smtplib|SMTP|sendmail|send_message|sendMail|ftplib|paramiko|boto3|WebSocket)\b/,
  /\bmethod['"]?\s*[:=]\s*['"`]?(?:POST|PUT|PATCH|DELETE)\b/i,
  /\brequest\s*\(\s*['"`]?(?:POST|PUT|PATCH|DELETE)\b/i,
  /\b(?:urlopen|Request)\s*\([^)]*(?:\bdata\s*=|,\s*\w)/,
  /\bCURLOPT_(?:POST|CUSTOMREQUEST|UPLOAD)/,
  /\b(?:socket\.(?:create_connection|connect)|create_connection|net\.connect|createConnection|IO::Socket|TCPSocket|fsockopen)\b/,
];
/** Libraries that talk to the web: `.post(` on anything else (a dict's .delete, a cache's .put) is not a request. */
const SCRIPT_WEB = /\b(?:requests|httpx|aiohttp|urllib\d?|http|https|axios|got|superagent|fetch|undici|ky|smtplib|nodemailer|ftplib|paramiko|boto3|websockets?|WebSocket|Net::HTTP|LWP|HTTP|Faraday|HTTParty|curl_\w+|socket|net|IO::Socket|TCPSocket|fsockopen|session|client)\b/;
/** Apps a script can send something with. */
const SCRIPT_APPS = /\b(?:tell\s+app(?:lication)?|Application\s*\()\s*(?:id\s+)?["']?(?:Mail|Messages|Microsoft Outlook|Microsoft Teams|Slack|Calendar|WhatsApp|WeChat|Telegram|Discord|com\.apple\.(?:mail|MobileSMS))\b/i;

/**
 * A program written out in the command (python3 -c, node -e, a heredoc) that sends something: a request with a write
 * method to a host that is not this Mac, a command it runs that is a write, mail or a message through an app. Text it
 * only holds (a test file it writes) is not code. A script file is not read here (docs/SECURITY.md says so).
 */
function scriptWrite(prog: string, text: string): Classified | null {
  const send = (host: string | null) => held('api.write', host, tr('gateHarden.aScriptThatSends', { prog }), text);
  if (prog === 'osascript' && ((SCRIPT_APPS.test(text) && /\b(?:send|make|delete|set|move|reply|forward|keystroke|click)\b/i.test(text)) || /\bkeystroke\b|\bkey code\b/i.test(text))) return send(null);
  const texts = [...text.matchAll(TEXTS)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '');
  const code = text.replace(TEXTS, (all: string, ...g: unknown[]) => {
    const v = String(g.slice(0, 5).find((x) => x !== undefined) ?? '');
    return /^(?:POST|PUT|PATCH|DELETE)$/i.test(v) ? all : all.startsWith('`') ? '``' : '""';
  });
  if (!startsNothing(prog, text) || /\bdo shell script\b/i.test(text)) {
    // A command as one text, as a list of words (["gh", "pr", "create"]), and node's spawn("curl", ["-d", …]).
    const words = (s: string) => [...s.matchAll(/["']([^"'\n]*)["']/g)].map((x) => quoted(x[1]!)).join(' ');
    const lists = [...text.matchAll(/[[(]\s*((?:["'][^"'\n]*["']\s*,\s*)+["'][^"'\n]*["'])/g)].map((m) => words(m[1]!));
    const calls = [...text.matchAll(/["']([\w./-]+)["']\s*,\s*\[([^\]]*)\]/g)].map((m) => `${m[1]!} ${words(m[2]!)}`);
    let first: Classified | null = null;
    for (const cmd of [...texts.filter((x) => /\s/.test(x)), ...lists, ...calls]) {
      for (const p of simpleCommands(cmd)) { const c = shellWrite(p, [], new Map(), 1); if (c?.decision === 'refuse') return c; first ??= c; }
    }
    if (first) return first;
  }
  if (!SCRIPT_WEB.test(code) || !SCRIPT_SENDS.some((re) => re.test(code))) return null;
  const hosts = texts.flatMap((x) => [...x.matchAll(/\b(?:https?|wss?|ftp|smtps?):\/\/[^\s"'`<>]+/gi)].flatMap((m) => hostOf(m[0]!)));
  const far = hosts.find((h) => !isLocalHost(h));
  if (!far && (hosts.length || texts.some((x) => LOCAL_NAMES.test(x)))) return null;
  return send(far ?? null);
}

/**
 * The second look at a call the classifier allowed: the outward write it missed, or null. Each simple command of a
 * shell call is looked at on its own (`bash -c "…"`, $( ), pipes and && are split first); the card shows the whole
 * command, so an approval lets through that command and no other (not the same part behind `export GH_REPO=…;`).
 */
export function secondLook(tool: string, input: Record<string, unknown>, cwd?: string): Classified | null {
  const call = toCall(tool, input);
  if (call.kind === 'connector') {
    // LazyWhale's own tools, the local browser, Grafana (its adapter judges it for both classifiers), and Slack drafts
    // (not sent: allowed on purpose).
    if (call.server === 'lazywhale' || BROWSER_SERVER.test(call.server) || /grafana/i.test(call.server)) return null;
    if (/slack/i.test(call.server) && /send_message_draft/.test(call.name)) return null;
    // A connector tool no adapter knows is held unless its name says that it only reads.
    if (looksLikeWrite(call.name, call.server)) {
      return held('unknown.write', null, tr('common.unknownWrite', { server: call.server, name: call.name }), str(input));
    }
    return null;
  }
  if (call.kind !== 'shell') return null;
  const cmd = call.command;
  // A refusal anywhere in the command wins over a write before it that only waits for a card.
  let first: Classified | null = null;
  const found = (c: Classified | null): boolean => { if (c && (!first || c.decision === 'refuse')) first = { ...c, payload: c.decision === 'refuse' ? c.payload : cmd }; return c?.decision === 'refuse'; };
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
    if (found(shellWrite(part, proxies, vars, 0, cwd))) return first;
  }
  for (const s of inlineScripts(cmd)) if (found(scriptWrite(s.prog, s.text))) return first;
  // A script the command writes and then runs itself.
  for (const w of writtenAndRun(cmd)) {
    if (found(w.prog ? scriptWrite(w.prog, w.text) : secondLook(tool, { command: w.text }, cwd))) return first;
  }
  return first;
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
  const m = /^\$(?:\{=?)?([A-Za-z_]\w*)\}?((?:\/[\w.+@-]+)*)$/.exec(word);
  if (!m) return null;
  const known = vars.get(m[1]!);
  if (known !== undefined) return known + m[2]!;
  return m[2] ? `x${m[2]}` : null;
}

/** The outward write in one simple command, or null. `extra`: proxy hosts set elsewhere in the command. */
export function shellWrite(part: string, extra: string[] = [], vars: Map<string, string> = new Map(), depth = 0, cwd?: string): Classified | null {
  const t = tokens(part);
  let at = commandAt(t);
  if (at < 0) return null;
  if (dynamic(t[at]!)) {
    const shown = shownProgram(t[at]!, vars);
    if (shown === null) return dynamicWrite(part, t, at, extra);
    // A value of several words is the program and its first arguments (`P="curl -d @f"; $P https://…`).
    t.splice(at, 1, ...tokens(shown));
  }
  at = runnerAt(t, at);
  const own = httpWrite(part, t, at, extra) ?? ghWrite(part, t, at, cwd) ?? gitPush(part, t, at) ?? nestedClaude(part, t, at) ?? nestedCodex(part, t, at) ?? sender(part, t, at);
  if (own || depth > 2) return own;
  // A program that runs another one named in its own arguments: find -exec, fd -x, docker run.
  const prog = programOf(t[at]!);
  let from = -1;
  if (prog === 'find') from = t.findIndex((w) => /^-(?:exec|execdir|ok|okdir)$/.test(w)) + 1;
  else if (prog === 'fd') from = t.findIndex((w) => /^(?:-[xX]|--exec|--exec-batch)$/.test(w)) + 1;
  else if (/^(?:docker|podman)$/.test(prog) && /^(?:run|exec|compose)$/.test(t[at + 1] ?? '')) from = t.findIndex((w, i) => i > at + 1 && (HTTP_PROGS.has(programOf(w)) || /^(?:bash|sh|gh|git)$/.test(programOf(w))));
  if (from <= at) return null;
  const rest = t.slice(from);
  const stop = prog === 'find' ? rest.findIndex((w) => w === ';' || w === '+') : -1;
  const cmd = stop < 0 ? rest : rest.slice(0, stop);
  const first = commandAt(cmd);
  if (first < 0) return null;
  const text = innerShell(cmd, first);
  for (const p of text !== null ? simpleCommands(text) : [cmd.map(quoted).join(' ')]) {
    const c = shellWrite(p, extra, vars, depth + 1, cwd);
    if (c) return c;
  }
  return null;
}
