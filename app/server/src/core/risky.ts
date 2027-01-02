import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { config } from '../config.ts';
import { executed, SCRIPT_RUNS, TEXTS, writtenAndRun } from './executed.ts';
import { hostsOf, isLocalHost } from './gateHarden.ts';
import { hiddenWord, pathIn, placed, type Placed } from './gitCalls.ts';
import { writesTo } from './sentFiles.ts';
import { inlineScripts } from './shellParts.ts';

/*
 * What the middle permission level ("Ask only for risky steps", settings.ts `permissionLevel`) still asks about:
 * deleting files outside the task's own folder, keys and secret folders, downloading or installing software, and
 * changing this Mac or the agents themselves. Ordinary commands, scripts and edits are none of these.
 *
 * It reads what Claude Code asked about, so it is a help against accidents, not a wall: what a script file does inside
 * is not seen. The action gate (gate.ts) has judged the call before this, in every level. What cannot be read asks.
 */
export type Risk = 'delete' | 'secret' | 'install' | 'system' | 'unread';

const HOME = homedir();
const SECRET_PLACE = /(?:^|[/=@:<>])(?:\.(?:ssh|aws|gnupg|kube|azure|password-store)(?:\/|$)|\.(?:netrc|npmrc|pypirc|git-credentials|pgpass|vault-token)$|\.docker\/config\.json$|\.config\/(?:gh|gcloud|op|lazywhale\/secrets)(?:\/|$)|Library\/(?:Keychains|Cookies|Messages|Mail|Passwords)(?:\/|$)|\.env(?:\.(?!example$|sample$|template$|dist$)[\w-]+)*$|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$)/i;
const KEY_FILE = /\.(?:pem|p12|pfx|p8|key|keychain(?:-db)?)$/i;
/** Files that decide what runs later, or what LazyWhale and the agents may do. */
const OWN_SETTINGS = ['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bashrc', '.bash_profile', '.profile', '.gitconfig', '.config/git', '.claude.json', '.claude/settings.json', '.claude/settings.local.json', '.claude/CLAUDE.md', '.claude/hooks',
  '.codex', '.config/opencode', '.grok', 'Library/LaunchAgents', '.config/lazywhale', '.local/share/lazywhale-app', '.local/state/lazywhale'].map((p) => join(HOME, p));
const SYSTEM = /^\/(?:private\/)?(?:etc|Library|System|usr|bin|sbin|opt|Applications)(?:\/|$)/;
const IN_REPO = /\/\.git\/(?:hooks|config)(?:\/|$)|\/\.claude\/(?:settings(?:\.local)?\.json|hooks)(?:\/|$)/;
/** Made again by the next build. */
const REMADE = /\/(?:node_modules|dist|build|target|coverage|__pycache__|\.cache|\.next|\.pytest_cache)(?:\/|$)|\/\.DS_Store$|\.pyc$/;

const inside = (p: string, root: string) => p === root || p.startsWith(`${root}/`);
/** Where a path really is: a link on the way is followed, also for a file that is not there yet. */
function real(p: string): string {
  try { return realpathSync(p); } catch { const up = dirname(p); return up === p ? p : join(real(up), basename(p)); }
}
const TMP = [...new Set(['/tmp', '/private/tmp', tmpdir()].map(real))];

const isSecret = (word: string, dir: string) => SECRET_PLACE.test(word) || (KEY_FILE.test(word) && (word.includes('/') || existsSync(resolve(dir, word)))) || /^(?:~|\/Users\/[^/]+)\/\.[^/]*[*?[]/.test(word);
function isProtected(path: string, root: string): boolean {
  const p = real(path);
  if (IN_REPO.test(p)) return true;
  if (inside(p, root) || TMP.some((t) => inside(p, t))) return false;
  return SYSTEM.test(p) || [...OWN_SETTINGS, config.dataDir].some((s) => inside(p, s) || inside(p, real(s)));
}
/** Deleting it loses nothing of yours: inside the task's folder or the temporary one (not the folder itself), or made by a build. */
function loose(word: string, dir: string, root: string): boolean {
  if (hiddenWord(word)) return false;
  const given = pathIn(dir, word.replace(/\/+$/, '') || '/'), p = join(real(dirname(given)), basename(given));
  if (/(?:^|\/)\.git(?:\/|$)/.test(p)) return false;
  return [root, ...TMP].some((r) => p !== r && p.startsWith(`${r}/`)) || REMADE.test(p);
}

const DELETES = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', 'truncate']);
const WRITERS = new Set(['cp', 'mv', 'tee', 'ln', 'install', 'chmod', 'chown', 'chflags', 'touch', 'mkdir', 'ditto', 'rsync', 'plutil', 'patch', 'dd']);
const SYSTEM_TOOLS = new Set(['sudo', 'doas', 'su', 'dd', 'diskutil', 'launchctl', 'crontab', 'osascript', 'shutdown', 'reboot', 'halt', 'csrutil', 'spctl', 'tccutil', 'systemsetup', 'networksetup', 'scutil', 'dscl', 'nvram', 'pmset', 'visudo', 'passwd']);
const SHELLS = /^(?:ba|z|da|k)?sh$|^(?:fish|source|\.|eval)$/;
/** Package managers, with the words that fetch something. */
const FETCH: Record<string, RegExp> = {
  npm: /^(?:i|install|add|ci|update|up|upgrade|create|init|link)$/, pnpm: /^(?:i|install|add|update|up|dlx|create)$/, yarn: /^(?:install|add|up|upgrade|dlx|create|global)$/, bun: /^(?:i|install|add|update|create)$/,
  pip: /^(?:install|download)$/, pip3: /^(?:install|download)$/, pipx: /^(?:install|run|upgrade|inject)$/, uv: /^(?:add|sync|pip|tool|python)$/, poetry: /^(?:add|install|update)$/, conda: /^(?:install|create|update)$/, mamba: /^(?:install|create|update)$/,
  brew: /^(?:install|reinstall|upgrade|uninstall|remove|tap|bundle|update|services)$/, port: /^(?:install|upgrade)$/, gem: /^(?:install|update)$/, bundle: /^(?:install|update|add)$/, cargo: /^(?:install|add|update)$/, go: /^(?:install|get)$/, rustup: /./,
  composer: /^(?:install|require|update)$/, apt: /./, 'apt-get': /./, softwareupdate: /./, installer: /./, mas: /^(?:install|upgrade)$/, docker: /^(?:pull|run|build|compose)$/, podman: /^(?:pull|run|build)$/, mise: /^(?:install|use|upgrade)$/, asdf: /^(?:install|plugin)$/, claude: /^(?:install|update|mcp|plugin)$/, code: /^--install-extension$/,
};
const SCRIPT_DELETES = /\brmtree\b|\bos\.(?:remove|unlink|rmdir|removedirs)\b|\.unlink\s*\(|\.rmdir\s*\(|\b(?:rm|rmdir|unlink)Sync\b|\bfs(?:\.promises)?\.(?:rm|rmdir|unlink)\b|\bsend2trash\b|\bFileUtils\.(?:rm|remove)|\bFile\.(?:delete|unlink)\b/;

/** `npx x` runs what a project has, and downloads it when it has none. */
function installed(name: string, dir: string): boolean {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, 'node_modules', '.bin', name))) return true;
    if (dirname(d) === d) return false;
  }
}
const firstWord = (args: string[]) => args.find((a) => !a.startsWith('-')) ?? '';

function ofStep(s: Placed, root: string): Risk | null {
  const { words, at, prog, dir } = s, args = words.slice(at + 1), before = words.slice(0, at + 1).map((w) => basename(w));
  if (before.some((w) => SYSTEM_TOOLS.has(w)) || /^mkfs/.test(prog)) return 'system';
  if (words.some((w) => isSecret(w, dir)) || prog === 'security' || prog === 'op' || prog === 'pass' || (prog === 'gh' && args[0] === 'auth' && args[1] === 'token')) return 'secret';
  const places = args.filter((a) => !a.startsWith('-'));
  // The whole home folder read or copied takes the keys with it.
  if ((/^(?:tar|cp|zip|rsync|ditto|rg)$/.test(prog) || (prog === 'grep' && args.some((a) => /^-\w*[rR]/.test(a) || a === '--recursive'))) && places.some((a) => inside(real(HOME), real(pathIn(dir, a))))) return 'secret';
  // The program itself is only known when it runs.
  if (hiddenWord(words[at]!) || (SHELLS.test(prog) && args.some((a) => hiddenWord(a) && (/^-\w*c$/.test(args[0] ?? '') || prog === 'eval')))) return 'unread';

  if (DELETES.has(prog)) { const t = places.filter((a) => !/^\d?[<>]/.test(a)); if (!t.length || t.some((a) => !loose(a, dir, root))) return 'delete'; }
  if (prog === 'find') {
    const from = args.slice(0, Math.max(0, args.findIndex((a) => /^[-(!]/.test(a)))), run = args[args.findIndex((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a)) + 1] ?? '';
    if ((args.includes('-delete') || DELETES.has(basename(run))) && (from.length ? from : ['.']).some((a) => hiddenWord(a) || (!inside(real(pathIn(dir, a)), root) && !loose(a, dir, root)))) return 'delete';
    if (args.some((a) => /^-exec/.test(a)) && SHELLS.test(basename(run))) return 'unread';
  }
  if (prog === 'mv' && places.length > 1) {
    const to = pathIn(dir, places.at(-1)!);
    if ((/^\/dev\/|\/\.Trash(?:\/|$)/.test(to) || TMP.some((t) => inside(real(to), t))) && places.slice(0, -1).some((a) => !loose(a, dir, root))) return 'delete';
  }
  if (prog === 'rsync' && args.some((a) => /^--(?:delete|remove-source)/.test(a)) && !loose(places.at(-1) ?? '$', dir, root)) return 'delete';
  if (prog === 'git') {
    let i = 0, where = dir;
    for (; i < args.length && args[i]!.startsWith('-'); i++) if (args[i] === '-C') where = pathIn(where, args[++i] ?? ''); else if (args[i] === '-c') i++;
    const sub = args[i] ?? '', rest = args.slice(i + 1);
    if (sub === 'config' && rest.includes('--global')) return 'system';
    if (sub === 'clone' && /:\/\/|^[\w.-]+@/.test(rest.find((a) => /:\/\/|@/.test(a)) ?? '')) return 'install';
    const loses = (sub === 'clean' && rest.some((a) => /^-\w*f|^--force/.test(a))) || (sub === 'reset' && rest.includes('--hard')) || (sub === 'stash' && /^(?:drop|clear)$/.test(rest[0] ?? '')) || sub === 'rm'
      || (sub === 'restore' && !rest.includes('--staged')) || (sub === 'checkout' && (rest.includes('--') || rest.includes('.') || rest.includes('-f'))) || (sub === 'branch' && rest.some((a) => /^-D$/.test(a))) || (sub === 'worktree' && rest[0] === 'remove');
    if (loses && (hiddenWord(where) || ![root, ...TMP].some((r) => inside(real(where), r)) || (sub === 'stash' || sub === 'branch'))) return 'delete';
  }

  const wanted = Object.hasOwn(FETCH, prog) ? FETCH[prog]! : null;
  if (wanted?.test(firstWord(args)) || (prog === 'code' && args.includes('--install-extension'))) return 'install';
  const runner = before.find((w) => /^(?:npx|bunx|pnpx|uvx)$/.test(w));
  if (runner && (runner === 'uvx' || !installed(prog === runner ? firstWord(args) : prog, dir))) return 'install';
  if (prog === 'wget' || prog === 'curl' || prog === 'aria2c') {
    const { hosts, hidden } = prog === 'aria2c' ? { hosts: ['x.example'], hidden: false } : hostsOf(prog, words, at);
    const out = args.flatMap((a, i) => (/^(?:-o|--output)$|^-[a-zA-Z]*o$/.test(a) ? [args[i + 1] ?? ''] : /^--output=/.test(a) ? [a.slice(9)] : []));
    const keeps = prog !== 'curl' || args.some((a) => /^-[a-zA-Z]*O/.test(a) || a === '--remote-name' || a === '--output-dir') || out.some((o) => o !== '/dev/null' && o !== '-') || writesTo(s.part, s).length > 0;
    if (keeps && (hidden || hosts.some((h) => !isLocalHost(h)))) return 'install';
  }

  const written = [...writesTo(s.part, s), ...(WRITERS.has(prog) || (prog === 'sed' && args.some((a) => /^-i|^--in-place/.test(a))) ? places : [])];
  if (written.some((w) => !hiddenWord(w) && isProtected(pathIn(dir, w), root))) return 'system';
  return prog === 'defaults' && /^(?:write|delete|import)$/.test(args[0] ?? '') ? 'system' : null;
}

/** A program written out in the command: what it deletes, the paths it names, and the commands it starts. */
function ofScript(prog: string, text: string, dir: string, root: string, depth: number): Risk | null {
  if (prog === 'osascript') return 'system';
  if (SCRIPT_DELETES.test(text)) return 'delete';
  const texts = [...text.matchAll(TEXTS)].map((m) => m.slice(1, 6).find((x) => x !== undefined) ?? '');
  for (const t of texts) {
    if (!t || /\s/.test(t)) continue;
    if (isSecret(t, dir)) return 'secret';
    if (/^[~/]/.test(t) && isProtected(pathIn(dir, t), root) && OWN_SETTINGS.some((s) => inside(pathIn(dir, t), s))) return 'system';
  }
  if (!SCRIPT_RUNS.test(text)) return null;
  // ['rm', '-rf', x] and 'rm -rf x'.
  for (const t of texts) {
    if (/^[\w./-]+$/.test(t) && (DELETES.has(basename(t)) || SYSTEM_TOOLS.has(basename(t)) || basename(t) === 'security')) return DELETES.has(basename(t)) ? 'delete' : 'system';
    if (/^\s*[\w./~$-]+\s+\S/.test(t)) { const r = ofCommand(t, dir, root, depth + 1); if (r) return r; }
  }
  const list = texts.findIndex((t) => Object.hasOwn(FETCH, t));
  return list >= 0 && FETCH[texts[list]!]!.test(texts[list + 1] ?? '') ? 'install' : null;
}

function ofCommand(cmd: string, dir: string, root: string, depth = 0): Risk | null {
  if (depth > 3) return 'unread';
  const shell = executed(cmd);
  // What is fetched is run at once.
  if (/\b(?:curl|wget)\b[^;\n]*\|\s*(?:\S+\s+)*?(?:\S*\/)?(?:(?:ba|z|da|k)?sh|python[\d.]*|node|ruby|perl)\b/.test(shell) || /(?:\b(?:ba|z|da)?sh|\bsource|\beval|(?:^|\s)\.)\s[^;\n]*(?:<\(|\$\(|`)\s*(?:curl|wget)\b/.test(shell)) return 'install';
  for (const s of placed(shell, dir)) { const r = ofStep(s, root); if (r) return r; }
  for (const s of inlineScripts(cmd)) { const r = ofScript(s.prog, s.text, dir, root, depth); if (r) return r; }
  for (const w of writtenAndRun(cmd)) { const r = w.prog ? ofScript(w.prog, w.text, dir, root, depth) : ofCommand(w.text, dir, root, depth + 1); if (r) return r; }
  return null;
}

/** Why this step asks in the middle level; null when it just runs. `root` is the task's own folder. */
export function riskOf(tool: string, input: Record<string, unknown>, cwd: string, root = cwd): Risk | null {
  try {
    const home = real(root);
    // The whole home folder is nobody's task folder.
    const own = inside(real(HOME), home) ? join(cwd, '\0none') : home;
    if (typeof input.command === 'string') return ofCommand(input.command, cwd, own);
    if (tool === 'Bash') return 'unread';
    if (/^mcp__computer-use__/.test(tool)) return 'system';
    if (tool.startsWith('mcp__')) return null;
    const path = input.file_path ?? input.notebook_path ?? input.path;
    if (typeof path !== 'string') return null;
    const p = pathIn(cwd, path);
    if (isSecret(p, cwd) || isSecret(real(p), cwd)) return 'secret';
    if (/^(?:Grep|Glob)$/.test(tool) && inside(real(HOME), real(p))) return tool === 'Grep' ? 'secret' : null;
    return /^(?:Edit|MultiEdit|Write|NotebookEdit)$/.test(tool) && isProtected(p, own) ? 'system' : null;
  } catch { return 'unread'; }
}
