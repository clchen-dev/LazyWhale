import type { ToolDraft } from '@ws/shared';
import { tr } from '../i18n.ts';

/*
 * What the user pasted to add a tool (docs/CONNECTIONS.md "粘贴添加工具"): a link, a command, or a JSON configuration
 * copied from elsewhere. It is only read here; nothing is started and nothing is asked of the network.
 */

const KEY = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/, HEADER = /^[A-Za-z0-9-]{1,100}$/;
/** A value that only marks where the key goes: YOUR_API_KEY, <token>, ${input:key}, xxxx, "…". */
const placeholder = (v: string) => !v.trim() || /^(<.*>|\$\{?.*\}?|\[.*\]|\.{3}|…|x{3,}|\*{3,})$/i.test(v.trim()) || /\byour[-_ ]|[-_]here$/i.test(v);
const names = (s: string) => [...s.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]!);

/** Splits a command as a shell would, without running one. Anything only a shell can do is refused. */
export function words(line: string): string[] {
  const out: string[] = [];
  let cur = '', open = false, quote = '';
  const text = line.replace(/\\\r?\n/g, ' ');
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && /["\\]/.test(text[i + 1] ?? '')) cur += text[++i];
      else cur += c;
    } else if (c === '"' || c === "'") { quote = c; open = true; }
    else if (c === '\\') { cur += text[++i] ?? ''; open = true; }
    else if (/\s/.test(c)) {
      if (c === '\n' && line.slice(i).trim()) throw new Error(tr('toolPaste.pasteOneCommandAt'));
      if (open) out.push(cur);
      cur = ''; open = false;
    } else if (/[|&;<>`]/.test(c) || (c === '$' && text[i + 1] === '(')) {
      throw new Error(tr('toolPaste.theCommandCannotContain', { character: c }));
    } else { cur += c; open = true; }
  }
  if (quote) throw new Error(tr('toolPaste.aQuoteIsNot'));
  if (open) out.push(cur);
  return out;
}

const PLAIN = new Set(['mcp', 'www', 'api', 'server', 'com', 'org', 'net', 'io', 'dev', 'ai', 'app', 'co', 'cn', 'sse']);
function nameOfUrl(url: string): string {
  const host = new URL(url).hostname;
  if (/^[\d.]+$/.test(host) || host === 'localhost') return host;
  return host.split('.').reverse().slice(1).find((p) => !PLAIN.has(p)) ?? host;
}
function nameOfCommand(command: string, args: string[]): string {
  const base = command.split('/').pop()!;
  const pkg = /^(npx|bunx|uvx|pnpm|yarn|npm|docker|node|python3?|deno|uv|bun)$/.test(base) ? args.find((a) => !a.startsWith('-') && !/^(run|exec|dlx|x|tool)$/.test(a)) ?? base : base;
  const parts = pkg.replace(/^@/, '').replace(/([^/])@[^/@]*$/, '$1').replace(/:[\w.-]+$/, '').split('/');
  const last = parts.pop()!.replace(/\.(m?[jt]s|py)$/, '');
  return last.replace(/^(mcp-server-|server-|mcp-)/, '').replace(/(-mcp-server|-mcp|-server)$/, '') || last;
}

/** A name that holds a key wherever it stands in it: GITHUB_PAT, DB_PASS, X-Auth-Token. */
const SECRET_NAME = /(?:^|[-_])(?:api[-_]?key|apikey|key|token|secret|password|passwd|pass|pwd|pat|auth|authorization|credentials?|cookie|bearer|jwt|dsn|session)(?:[-_]|$)/i;
/** Headers that only say what is sent or wanted. */
const PLAIN_HEADER = /^(?:accept(?:-.*)?|content-.*|user-agent|origin|referer|host|connection|cache-control|mcp-protocol-version)$/i;
/** A key written into the address (?api_key=…) or behind its own flag (--api-key …, --header "Authorization: …", -e NAME=…) becomes a key of its own, so it goes to the Keychain. */
const KEYISH = /^-*(?:[\w-]*[-_])?(?:api[-_]?key|apikey|key|token|secret|password)$/i;
function lift(d: ToolDraft): ToolDraft {
  const keys = [...(d.keys ?? [])];
  const put = (label: string, value: string) => {
    const base = label.replace(/^-+/, '').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
    let name = base;
    for (let n = 2; keys.some((k) => k.name === name && k.value !== value); n++) name = `${base}_${n}`;
    if (!keys.some((k) => k.name === name)) keys.push({ where: 'env', name, ...(placeholder(value) ? {} : { value }) });
    return `\${${name}}`;
  };
  const known = (v: string) => /^\$\{\w+\}$/.test(v);
  if (d.kind === 'http') return { ...d, keys, url: d.url?.replace(/([?&])([\w-]+)=([^&#]+)/g, (m, sep: string, k: string, v: string) => {
    if (!KEYISH.test(k) || known(v)) return m;
    let plain = v; try { plain = decodeURIComponent(v); } catch { /* as it is */ }
    return `${sep}${k}=${put(k, plain)}`;
  }) };
  /** What -H and -e carry, with the key taken out; null when there is none in it. */
  const carried = (flag: string, v: string): string | null => {
    if (/^(?:-H|--headers?)$/.test(flag)) {
      const m = /^([\w-]+)(\s*:\s*)((?:Bearer|Basic|Token)\s+)?(.+)$/i.exec(v);
      return m && !PLAIN_HEADER.test(m[1]!) && !known(m[4]!) ? `${m[1]}${m[2]}${m[3] ?? ''}${put(m[1]!, m[4]!)}` : null;
    }
    const m = /^(?:-e|--env)$/.test(flag) ? /^([A-Za-z_]\w*)=(.+)$/.exec(v) : null;
    return m && !known(m[2]!) && (SECRET_NAME.test(m[1]!) || /:\/\/[^/@\s]+@/.test(m[2]!)) ? `${m[1]}=${put(m[1]!, m[2]!)}` : null;
  };
  const args = (d.args ?? []).map((a, i, l) => {
    const joined = /^(--(?:headers?|env))=(.+)$/.exec(a) ?? /^(-[He])(?=[\w-]+\s*[:=])(.+)$/.exec(a);
    const inside = joined ? carried(joined[1]!, joined[2]!) : i ? carried(l[i - 1]!, a) : null;
    if (inside !== null) return joined ? a.slice(0, a.length - joined[2]!.length) + inside : inside;
    const eq = /^(--?[\w-]+)=(.+)$/.exec(a);
    if (eq && KEYISH.test(eq[1]!) && !known(eq[2]!)) return `${eq[1]}=${put(eq[1]!, eq[2]!)}`;
    return i && /^--/.test(l[i - 1]!) && KEYISH.test(l[i - 1]!) && !a.startsWith('-') && !known(a) ? put(l[i - 1]!, a) : a;
  });
  return { ...d, keys, args };
}

/** Checks a draft whole, wherever it came from: the page sends it back when it is added. Throws what to fix. */
export function checkDraft(d: ToolDraft): ToolDraft {
  const name = String(d.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const plain = (v: unknown, max = 4000): string => { if (typeof v !== 'string' || v.length > max || /[\0\r\n]/.test(v)) throw new Error(tr('toolPaste.itIsTooLong')); return v; };
  const keys = (Array.isArray(d.keys) ? d.keys : []).map((k) => {
    if (k.where !== 'env' && k.where !== 'header') throw new Error('where');
    if (!(k.where === 'env' ? KEY : HEADER).test(String(k.name))) throw new Error(tr('toolPaste.notAValidKey', { name: String(k.name).slice(0, 60) }));
    return { where: k.where, name: k.name, ...(k.value ? { value: plain(k.value) } : {}) };
  });
  const add = (text: string) => { for (const n of names(text)) {
    if (!KEY.test(n)) throw new Error(tr('toolPaste.cannotReadOnlyWorks', { n }));
    if (!keys.some((k) => k.where === 'env' && k.name === n)) keys.push({ where: 'env', name: n });
  } };
  if (d.kind === 'http') {
    const url = plain(d.url).trim();
    let u: URL;
    try { u = new URL(url); } catch { throw new Error(tr('toolPaste.thisIsNotA')); }
    const local = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error(tr('toolPaste.theLinkMustUse'));
    if (u.username || u.password) throw new Error(tr('toolPaste.theLinkHasA'));
    add(url);
    return { name: name || nameOfUrl(url), kind: 'http', url, keys };
  }
  if (d.kind !== 'stdio') throw new Error(tr('toolPaste.thisConfigurationCannotBe'));
  const command = plain(d.command).trim(), args = (d.args ?? []).map((a) => plain(a));
  if (!command) throw new Error(tr('toolPaste.thereIsNoCommand'));
  if (args.length > 100) throw new Error(tr('toolPaste.tooManyArguments'));
  if (keys.some((k) => k.where === 'header')) throw new Error(tr('toolPaste.aCommandTakesNo'));
  for (const a of args) add(a);
  return { name: name || nameOfCommand(command, args), kind: 'stdio', command, args, keys };
}

function fromCommand(line: string): ToolDraft {
  let w = words(line.replace(/^\s*[$%]\s+/, ''));
  const keys: ToolDraft['keys'] = [];
  const pair = (s: string, sep: string, where: 'env' | 'header') => {
    const i = s.indexOf(sep), name = (i < 0 ? s : s.slice(0, i)).trim(), value = i < 0 ? '' : s.slice(i + 1).trim();
    keys.push({ where, name, ...(placeholder(value) ? {} : { value }) });
  };
  // "claude mcp add …" and "codex mcp add …", as many tools' own pages say it.
  if (/^(claude|codex)$/.test(w[0] ?? '') && w[1] === 'mcp' && w[2] === 'add') {
    const rest: string[] = [];
    let own = w.slice(3), url = '';
    const dash = own.indexOf('--');
    const after = dash < 0 ? [] : own.slice(dash + 1);
    if (dash >= 0) own = own.slice(0, dash);
    for (let i = 0; i < own.length; i++) {
      const a = own[i]!, [flag, joined] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
      const value = () => joined ?? own[++i] ?? '';
      if (/^(-e|--env)$/.test(flag)) pair(value(), '=', 'env');
      else if (/^(-H|--header)$/.test(flag)) pair(value(), ':', 'header');
      else if (/^(-t|--transport|-s|--scope)$/.test(flag)) value();
      else if (flag === '--url') url = value();
      else if (a.startsWith('-')) throw new Error(tr('toolPaste.cannotReadTryPasting', { text: a }));
      else rest.push(a);
    }
    const name = rest.shift() ?? '', cmd = [...rest, ...after];
    if (url || /^https?:\/\//.test(cmd[0] ?? '')) return { name, kind: 'http', url: url || cmd[0]!, keys };
    return { name, kind: 'stdio', command: cmd[0] ?? '', args: cmd.slice(1), keys };
  }
  if (w[0] === 'env') w = w.slice(1);
  while (/^[A-Za-z_]\w*=/.test(w[0] ?? '')) pair(w.shift()!, '=', 'env');
  return { name: '', kind: 'stdio', command: w[0] ?? '', args: w.slice(1), keys };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
function fromJson(text: string): ToolDraft[] {
  let raw: unknown;
  const tries = [text, `{${text.replace(/,\s*$/, '')}}`];
  for (const t of tries) { try { raw = JSON.parse(t.replace(/,(\s*[}\]])/g, '$1')); break; } catch { /* the next form */ } }
  if (!isObj(raw)) throw new Error(tr('toolPaste.thisJsonIsNot'));
  const one = (o: Obj) => typeof o.command === 'string' || typeof o.url === 'string' || typeof o.serverUrl === 'string' || typeof o.httpUrl === 'string';
  const inner = [raw.mcpServers, raw.servers, isObj(raw.mcp) ? raw.mcp.servers ?? raw.mcp : null, raw.context_servers].find(isObj);
  const all: [string, unknown][] = one(raw) ? [[String(raw.name ?? ''), raw]] : Object.entries(inner ?? raw);
  const out = all.filter((e): e is [string, Obj] => isObj(e[1]) && one(e[1])).map(([name, o]): ToolDraft => {
    const keys: ToolDraft['keys'] = [];
    const take = (v: unknown, where: 'env' | 'header') => { if (isObj(v)) for (const [k, x] of Object.entries(v)) { const value = String(x ?? ''); keys.push({ where, name: k, ...(placeholder(value) ? {} : { value }) }); } };
    take(o.env, 'env');
    const url = o.url ?? o.serverUrl ?? o.httpUrl;
    if (typeof o.command !== 'string') { take(o.headers, 'header'); return { name, kind: 'http', url: String(url), keys }; }
    return { name, kind: 'stdio', command: o.command, args: Array.isArray(o.args) ? o.args.map(String) : [], keys };
  });
  if (!out.length) throw new Error(tr('toolPaste.noToolWasFound'));
  return out;
}

/** Reads what was pasted; several servers in one JSON come back as several drafts. */
export function readPaste(text: string): ToolDraft[] { return read(text).map((d) => checkDraft(lift(d))); }
function read(text: string): ToolDraft[] {
  const t = text.trim().replace(/^```\w*\s*\n?|\n?```$/g, '').trim();
  if (!t) throw new Error(tr('toolPaste.pasteALinkA'));
  if (t.length > 50_000) throw new Error(tr('toolPaste.itIsTooLong2'));
  if (/^[{"]/.test(t)) return fromJson(t);
  if (/^[a-z][\w+.-]*:\/\/\S+$/i.test(t)) return [{ name: '', kind: 'http', url: t, keys: [] }];
  return [fromCommand(t)];
}
