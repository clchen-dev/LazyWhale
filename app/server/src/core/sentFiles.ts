import { hiddenWord, pathIn, placed, type Placed } from './gitCalls.ts';
import { inlineScripts, options, tokens, type Heredoc } from './shellParts.ts';

/*
 * Which files a shell command writes and which it sends, for the secret check (secrets.ts): every redirect and every
 * `tee`, not only the first, and the file behind `curl -d @file` or `gh gist create file`, whose text is not in the
 * command.
 */

/** The files a part writes with `>`, `>>` or `tee`, as written. */
export function writesTo(part: string, p: Placed | undefined): string[] {
  const out: string[] = [];
  let q: string | null = null;
  for (let i = 0; i < part.length; i++) {
    const ch = part[i]!;
    if (q) { if (ch === '\\' && q === '"') i++; else if (ch === q) q = null; continue; }
    if (ch === '\\') { i++; continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if (ch !== '>') continue;
    while (/[>|]/.test(part[i + 1] ?? '')) i++;
    // `2>&1` joins two outputs; `>&file` writes one.
    const rest = part.slice(i + 1);
    if (/^&\s*(?:\d|-)/.test(rest) || rest.startsWith('(')) continue;
    const to = tokens(/^&?\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'<>])+/.exec(rest)?.[0].replace(/^&/, '') ?? '')[0];
    if (to) out.push(to);
  }
  if (p?.prog === 'tee') {
    const own = new Set(out);
    out.push(...p.words.slice(p.at + 1).filter((w, i, all) => !/^-|[<>]/.test(w) && !/[<>]$/.test(all[i - 1] ?? '') && !own.has(w)));
  }
  return out.filter((f) => !/^\/dev\//.test(f));
}

/** The command without the steps that write to allowed places only (your secrets folder): what they hold stays there. */
export function besideAllowed(cmd: string, steps: Placed[], bodies: Heredoc[], allowed: (path: string) => boolean): { text: string; to: string[] } {
  let text = cmd.replace(/\\\r?\n/g, ' ');
  const to: string[] = [], safe: string[] = [];
  for (const p of steps) {
    const files = writesTo(p.part, p);
    const bad = files.filter((f) => hiddenWord(f) || !allowed(pathIn(p.dir, f)));
    to.push(...bad);
    if (files.length && !bad.length) safe.push(p.part);
  }
  const whole = text;
  for (const part of safe) {
    for (const h of bodies) if (part.startsWith(h.before.trim()) && h.before.trim()) text = text.replace(whole.slice(h.start, h.end), () => '');
    text = text.replace(part, () => '');
  }
  return { text, to };
}

const CURL_SHORT: Record<string, string> = { d: 'data', F: 'form', T: 'upload-file', H: 'header', o: 'output', u: 'user', A: 'user-agent', e: 'referer', b: 'cookie', c: 'cookie-jar', X: 'request', K: 'config',
  x: 'proxy', w: 'write-out', m: 'max-time', r: 'range', C: 'continue-at', E: 'cert', U: 'proxy-user', Y: 'speed-limit', y: 'speed-time', z: 'time-cond', D: 'dump-header', P: 'ftp-port', Q: 'quote', t: 'telnet-option' };
const CURL_VALUES = new Set([...Object.values(CURL_SHORT), 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode', 'json', 'form-string', 'url', 'url-query', 'connect-timeout', 'cert-type', 'key', 'key-type', 'cacert', 'capath',
  'resolve', 'connect-to', 'retry', 'retry-delay', 'retry-max-time', 'preproxy', 'socks4', 'socks4a', 'socks5', 'socks5-hostname', 'unix-socket', 'abstract-unix-socket', 'interface', 'limit-rate', 'max-filesize',
  'max-redirs', 'noproxy', 'oauth2-bearer', 'pass', 'proto', 'proxy-header', 'stderr', 'trace', 'trace-ascii', 'variable', 'aws-sigv4', 'ciphers', 'engine', 'mail-from', 'mail-rcpt', 'output-dir', 'pinnedpubkey', 'netrc-file']);
const GH_SHORT = { F: 'F', f: 'f', b: 'body', t: 'title', R: 'repo', d: 'd', n: 'notes', H: 'H', X: 'method', q: 'jq', B: 'base', a: 'a', l: 'label', m: 'm', r: 'r', c: 'c', p: 'p' };
/** gh's options whose next word is no file to upload: its long ones, and the short ones of `gist create` and `release create`. */
const GH_VALUES = new Set(['F', 'f', 'body', 'title', 'repo', 'notes', 'method', 'jq', 'base', 'label', 'body-file', 'notes-file', 'input', 'field', 'raw-field', 'header', 'hostname', 'desc', 'filename', 'target', 'discussion-category',
  'notes-start-tag', 'template', 'preview', 'cache', 'head', 'reviewer', 'assignee', 'milestone', 'project', 'recover', 'add-label', 'remove-label', 'add-reviewer', 'remove-reviewer', 'add-assignee', 'remove-assignee', 'add']);

/** `-` stands for the command's input: what is piped or redirected into it. */
function filesOf(p: Placed): string[] {
  const args = p.words.slice(p.at + 1);
  const out: string[] = [];
  const at = (v: string) => { const m = /^(?:[^@=]*=?)?@(.+)$/.exec(v); if (m) out.push(m[1]!); };
  if (p.prog === 'curl') {
    for (const [name, v] of options(args, CURL_SHORT, CURL_VALUES)) {
      if (/^(?:data|data-ascii|data-binary|json)$/.test(name)) { if (v.startsWith('@')) out.push(v.slice(1)); }
      else if (name === 'data-urlencode') { if (/^[^=@]*@/.test(v)) at(v); }
      else if (name === 'form') { const m = /^[^=]*=[@<](.+)$/.exec(v); if (m) out.push(...m[1]!.split(',').map((f) => f.split(';')[0]!.replace(/^"|"$/g, ''))); }
      else if (name === 'upload-file') out.push(...(/^\{.*\}$/.test(v) ? v.slice(1, -1).split(',') : [v === '.' ? '-' : v]));
    }
  } else if (p.prog === 'wget') {
    for (const [name, v] of options(args, {}, new Set(['post-file', 'body-file']))) if (/^(?:post|body)-file$/.test(name)) out.push(v);
  } else if (/^(?:https?|xhs?)$/.test(p.prog)) {
    for (const a of args) { const m = /^(?:[\w.[\]-]*(?::?=)?)@(.+)$/.exec(a); if (m && !a.startsWith('-')) out.push(m[1]!.split(';')[0]!); }
  } else if (p.prog === 'gh') {
    const [group, sub] = args;
    // `gh secret set -f .env` puts secrets where they belong.
    if (group === 'secret') return [];
    const o = options(args.slice(group === 'api' ? 1 : 2), GH_SHORT, GH_VALUES), rest = o.filter(([n]) => n === '').map(([, v]) => v).filter((w) => !/[<>]/.test(w));
    for (const [name, v] of o) {
      if (group === 'api' ? name === 'input' : /^(?:F|body-file|notes-file)$/.test(name) && !(name === 'F' && sub === 'edit' && group === 'gist')) out.push(v);
      else if (group === 'api' && /^(?:F|field)$/.test(name)) { const m = /^[^=]*=@(.+)$/.exec(v); if (m) out.push(m[1]!); }
      else if (group === 'gist' && /^(?:a|add)$/.test(name) && v) out.push(v);
    }
    if (group === 'gist' && /^(?:create|new)$/.test(sub ?? '')) out.push(...rest);
    if (group === 'gist' && sub === 'edit') out.push(...rest.slice(1));
    if (group === 'release' && /^(?:create|new|upload)$/.test(sub ?? '')) out.push(...rest.slice(1).map((f) => f.split('#')[0]!));
  } else if (p.prog === 'scp' || p.prog === 'rsync') {
    const words = options(args, { P: 'port', i: 'identity', F: 'config', o: 'option', J: 'jump', l: 'limit', S: 'program', c: 'cipher', e: 'rsh' }, new Set(p.prog === 'scp' ? ['port', 'identity', 'config', 'option', 'jump', 'limit', 'program', 'cipher'] : ['rsh', 'exclude', 'include', 'exclude-from', 'include-from', 'files-from', 'port']))
      .filter(([n, v]) => n === '' && !/^\d*[<>]/.test(v)).map(([, v]) => v);
    out.push(...words.slice(0, -1).filter((w) => !/^[^/]*:/.test(w)));
  } else return [];
  return out;
}

/** What only passes a file's text on: its files reach the command it is piped into. */
const PASSES_ON = new Set(['cat', 'jq', 'yq', 'sed', 'awk', 'gawk', 'head', 'tail', 'grep', 'rg', 'tr', 'cut', 'sort', 'envsubst', 'base64', 'tee', 'gzip']);
/** The files the steps of a command send, as absolute paths; `hidden` when one is only known when the shell runs. */
export function sendsFiles(steps: Placed[]): { files: string[]; hidden: string[] } {
  const files = new Set<string>(), hidden: string[] = [];
  const put = (p: Placed, f: string) => { if (hiddenWord(f) || /[*?]/.test(f)) hidden.push(f); else if (f) files.add(pathIn(p.dir, f)); };
  for (const p of steps) {
    for (const f of filesOf(p)) {
      if (f !== '-' && f !== '/dev/stdin') { put(p, f); continue; }
      for (const m of p.part.matchAll(/(?:^|[^<&\d])<\s*([^\s<>&"']+)/g)) put(p, m[1]!);
      for (const q of steps) if (q !== p && PASSES_ON.has(q.prog)) for (const w of q.words.slice(q.at + 1)) if (!w.startsWith('-') && /^[\w./~+@:-]+$/.test(w) && /[./]/.test(w)) files.add(`?${pathIn(q.dir, w)}`);
    }
  }
  return { files: [...files], hidden };
}

/** Programs that leave a file they name as it is. */
const ONLY_READS = new Set([...PASSES_ON, 'ls', 'stat', 'wc', 'test', '[', '[[', 'echo', 'printf', 'file', 'diff', 'cmp', 'less', 'more', 'md5', 'shasum', 'sha256sum', 'sha1sum', 'realpath', 'basename', 'dirname', 'du', 'open', 'git', 'gh', 'curl', 'wget', 'cd', 'set', 'export', 'true', 'sleep', 'uniq', 'nl', 'xxd', 'strings']);
/**
 * The first file a command sends that the same command may write before: the card shows, and the secret check reads, the
 * file as it is now, not as it will be when it goes out. A write is a redirect, `tee`, `sed -i`, or a step or an inline
 * script of another program that names the file.
 */
export function writesWhatItSends(cmd: string, cwd: string): string | null {
  const steps = placed(cmd, cwd);
  const sent = new Set(sendsFiles(steps).files.map((f) => f.replace(/^\?/, '')));
  if (!sent.size) return null;
  const senders = new Set(steps.filter((p) => filesOf(p).length));
  for (const p of steps) {
    for (const f of writesTo(p.part, p)) { const to = pathIn(p.dir, f); if (sent.has(to)) return to; }
    const inPlace = (p.prog === 'sed' || p.prog === 'yq' || p.prog === 'sort') && p.words.some((w) => (p.prog === 'sort' ? /^(?:-o|--output)/ : /^(?:-[a-zA-Z]*i|--in-?place)/).test(w));
    if (senders.has(p) || (ONLY_READS.has(p.prog) && !inPlace)) continue;
    for (const w of p.words.slice(p.at + 1)) { const to = pathIn(p.dir, w.replace(/^[^=]*=/, '')); if (sent.has(to) || sent.has(pathIn(p.dir, w))) return to; }
    // `cp new/body.md .` and `mv body.md out/`: the file lands in the folder under its own name.
    if (/^(?:cp|mv|install|ln)$/.test(p.prog)) { const args = p.words.slice(p.at + 1).filter((w) => !w.startsWith('-')), into = args.at(-1); if (into) for (const a of args.slice(0, -1)) { const to = pathIn(pathIn(p.dir, into), a.split('/').pop()!); if (sent.has(to)) return to; } }
  }
  const scripts = inlineScripts(cmd);
  for (const f of sent) if (scripts.some((x) => x.text.includes(f.split('/').pop()!))) return f;
  return null;
}
