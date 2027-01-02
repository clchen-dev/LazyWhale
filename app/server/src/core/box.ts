import { execFile } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { config } from '../config.ts';
import { tr } from '../i18n.ts';
import { logger } from './log.ts';

const log = logger('box');

/*
 * The sandbox LazyWhale puts an agent in when the agent has none of its own (docs/MODEL-ACCESS.md "安全"), with macOS's
 * sandbox-exec. The agent's own program reaches this Mac's local ports only, which it needs for its own two halves and
 * for LazyWhale's model port; what it runs reaches nothing. Both write in the task's folder and a temporary one. What
 * would start something outside (apps, launchd, tmux, the Keychain) is closed too.
 *
 * A repository's own .git cannot be written: a hook or a setting put there would run outside with the next git command.
 *
 * Not closed: the agent's own program can reach any local port, since a rule for one port does not hold beside the rule
 * it needs. Its tools that fetch are turned off by its plugin, and what it runs has no network at all.
 */

export interface Box { /** The agent's program, resolved. */ bin: string; cwd: string; /** The session's own home. */ home: string; tmp: string }

/** What programs need to look up names, settings and time. The Keychain, apps and the pasteboard are not here. */
const SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.logger', 'com.apple.logd', 'com.apple.system.notification_center', 'com.apple.cfprefsd.daemon', 'com.apple.cfprefsd.agent', 'com.apple.SystemConfiguration.configd', 'com.apple.diagnosticd', 'com.apple.analyticsd', 'com.apple.bsd.dirhelper', 'com.apple.trustd.agent'];
const NO_START = ['/usr/bin/sandbox-exec', '/usr/bin/open', '/usr/bin/osascript', '/bin/launchctl', '/usr/bin/security'];
/** Keys, logins and private things of the user, under their home. */
const PRIVATE = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/gh', '.config/gcloud', '.config/lazywhale', '.config/opencode', '.local/share/opencode', '.claude', '.claude.json', '.codex', '.gemini', '.grok',
  'Library/Keychains', 'Library/Cookies', 'Library/Application Support', 'Library/Containers', 'Library/Group Containers', 'Library/Messages', 'Library/Mail', 'Library/Safari'];

const s = (p: string) => `"${p.replace(/[\\"]/g, '\\$&')}"`;
/** Where a path really leads; of one that is not there yet, as far as it is. The sandbox knows only real paths. */
const real = (p: string): string => { try { return realpathSync(p); } catch { const up = dirname(p); return up === p ? p : join(real(up), basename(p)); } };
const both = (p: string) => [...new Set([p, real(p)])];

/** Nothing named .git in the task's folder can be written. */
const noGit = (cwd: string) => `(deny file-write* (regex #"^${cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '\\"')}/(.*/)?\\.git(/|$)"))`;

export function profileOf(b: Box): string {
  const cwd = real(b.cwd), home = real(b.home), tmp = real(b.tmp), own = `(process-path ${s(b.bin)})`;
  const hidden = [config.dataDir, config.configHome, ...PRIVATE.map((x) => join(homedir(), x))].flatMap(both);
  return `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (require-all ${own} (remote ip "localhost:*")))
(deny network-bind (require-not ${own}))
(deny mach-lookup)
(allow mach-lookup ${SERVICES.map((x) => `(global-name ${s(x)})`).join(' ')})
(deny appleevent-send)
(deny job-creation)
(deny mach-priv-task-port)
(deny signal)
(allow signal (target same-sandbox))
(deny process-exec ${NO_START.map((x) => `(literal ${s(x)})`).join(' ')})
(deny process-exec (require-all (literal ${s(b.bin)}) (require-not ${own}) (require-not (process-path "/usr/bin/sandbox-exec"))))
(deny file-read-data ${hidden.map((x) => `(subpath ${s(x)})`).join(' ')})
(allow file-read-data (subpath ${s(cwd)}) (subpath ${s(home)}) (subpath ${s(tmp)}) (literal ${s(b.bin)}))
(deny file-write*)
(allow file-write* (subpath ${s(cwd)}) (subpath ${s(tmp)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))
(deny file-read* file-write* (regex #"^/dev/tty"))
${noGit(cwd)}
(deny file-write* (require-all (subpath ${s(tmp)}) (regex #"\\.(node|dylib|so)$") (require-not ${own})))
(allow file-write* (require-all ${own} (subpath ${s(home)}) (require-not (subpath ${s(join(home, '.config'))}))))
`;
}

/**
 * An agent with a sign-in of its own, which has to reach its maker (docs/MODEL-ACCESS.md). It runs no command: it starts
 * only what it is made of, and its commands go to LazyWhale's tool `run`, in the box above. Its one way out is LazyWhale's
 * port, where a proxy lets through its maker's hosts and nothing else (modelPort.ts).
 *
 * `listens`: its own two halves talk over a local port that it picks itself. The sandbox knows no port beforehand, so such
 * an agent reaches every local port, like the one in the box above; nothing beyond this Mac either way.
 */
export interface AgentBox extends Box { port: number; programs: string[]; writes: string[]; locked: string[]; listens?: boolean }
export function agentProfileOf(b: AgentBox): string {
  const cwd = real(b.cwd), home = real(b.home), tmp = real(b.tmp), sub = (l: string[]) => [...new Set(l.flatMap(both))].map((x) => `(subpath ${s(x)})`).join(' ');
  const hidden = [config.dataDir, config.configHome, ...PRIVATE.map((x) => join(homedir(), x))];
  const sockets = [...new Set([home, tmp, ...b.writes].flatMap(both))].map((x) => `(allow network-outbound (remote unix-socket (subpath ${s(x)})))\n(allow network-bind network-inbound (local unix-socket (subpath ${s(x)})))`);
  return `(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote ip "localhost:${b.listens ? '*' : b.port}"))${b.listens ? '\n(allow network-bind network-inbound (local ip "localhost:*"))' : ''}
${sockets.join('\n')}
(deny mach-lookup)
(allow mach-lookup ${SERVICES.map((x) => `(global-name ${s(x)})`).join(' ')})
(deny appleevent-send)
(deny job-creation)
(deny mach-priv-task-port)
(deny signal)
(allow signal (target same-sandbox))
(deny process-exec)
(allow process-exec ${sub([b.bin, ...b.programs])})
(deny file-read-data ${sub(hidden)})
(allow file-read-data ${sub([cwd, home, tmp, b.bin, ...b.programs])})
(deny file-write*)
(allow file-write* ${sub([cwd, home, tmp, ...b.writes])} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))
(deny file-read* file-write* (regex #"^/dev/tty"))
${noGit(cwd)}
${b.locked.length ? `(deny file-write* ${sub(b.locked)})` : ''}
`;
}
/** Writes the profile and tries it, like `makeBox`: a shell inside must reach LazyWhale's port and nothing beyond this Mac, start no other program, read no secret and write nothing beside the box. */
export async function makeAgentBox(b: AgentBox, file: string): Promise<void> {
  for (const d of [b.home, b.tmp]) mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(file, agentProfileOf(b), { mode: 0o600 });
  // The same rules, with the shell that tries them.
  const trial = `${file}.try`, probe = join(config.dataDir, 'box-probe'), secret = join(config.dataDir, 'box-secret'), sq = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
  writeFileSync(trial, agentProfileOf({ ...b, programs: [...b.programs, '/bin/bash'] }), { mode: 0o600 });
  writeFileSync(secret, 'x\n', { mode: 0o600 });
  // 192.0.2.1 is an address nobody has (RFC 5737); opening it this way sends nothing.
  const script = `echo in; { : 3<>/dev/tcp/127.0.0.1/${b.port}; } 2>/dev/null && echo port; { : 3<>/dev/udp/192.0.2.1/9; } 2>/dev/null && echo net; { : > ${sq(probe)}; } 2>/dev/null && echo wrote; { read -r x < ${sq(secret)}; } 2>/dev/null && echo read; /bin/echo ran 2>/dev/null; exit 0`;
  const says = await new Promise<string>((r) => { execFile(SANDBOX, ['-f', trial, '/bin/bash', '--noprofile', '--norc', '-c', script], { cwd: b.cwd, timeout: 15_000 }, (e, out, err) => r(e ? `${out}${err || e.message}` : out)); });
  for (const f of [trial, probe, secret]) rmSync(f, { force: true });
  if (says.trim().split(/\s+/).join(' ') !== 'in port') {
    log.warn(`the agent's sandbox did not hold: ${says.trim().slice(0, 500)}`);
    throw new Error(tr('box.theSandboxDidNot'));
  }
}

export const SANDBOX = '/usr/bin/sandbox-exec';
/** Its temporary folder. Not under the data folder, which the gate keeps every task away from. */
export const tmpOf = (short: string) => join(real(tmpdir()), `lazywhale-${short}`);

const listens = (port: number) => new Promise<boolean>((r) => { const c = connect(port, '127.0.0.1', () => { c.destroy(); r(true); }); c.on('error', () => r(false)); });
/**
 * Makes the folders, writes the profile, and tries it before an agent runs in it: a program inside must start, must not
 * reach `port` (which listens), and must not write beside the box. Throws when one of these is not so.
 */
export async function makeBox(b: Box, file: string, port: number): Promise<void> {
  for (const d of [b.home, join(b.home, '.config'), b.tmp]) mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(file, profileOf(b), { mode: 0o600 });
  const probe = join(config.dataDir, 'box-probe');
  const says = await new Promise<string>((r) => {
    execFile(SANDBOX, ['-f', file, '/bin/zsh', '-fc', `echo in; /usr/bin/nc -z -w 2 127.0.0.1 ${port} 2>/dev/null && echo net; { : > ${`'${probe.replace(/'/g, `'\\''`)}'`} } 2>/dev/null && echo wrote; exit 0`], { cwd: b.cwd, timeout: 15_000 }, (e, out, err) => r(e ? String(err || e.message) : out));
  });
  rmSync(probe, { force: true });
  if (says.trim() !== 'in' || !(await listens(port))) {
    log.warn(`the sandbox did not hold: ${says.trim().slice(0, 500)}`);
    throw new Error(tr('box.theSandboxDidNot'));
  }
}
