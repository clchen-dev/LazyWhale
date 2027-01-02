import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, readdir, rename, rm, stat, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress } from 'node:zlib';
import type { AgentInstall, AgentPackage } from '@lazywhale/plugin-sdk';
import { config } from '../config.ts';
import { tr } from '../i18n.ts';
import { run } from '../sh.ts';
import { logger } from './log.ts';

const log = logger('agentInstall');

/*
 * One click gets a coding agent. An agent of a plugin: the version LazyWhale was tried
 * with, from its maker's own address, checked against the sum in the plugin's manifest, into the plugin's own folder.
 * What the user has of it on this Mac stays as it is, and nothing is asked for a password. Claude Code: its maker's own
 * installer, the same as the one line for a terminal. One install at a time for each agent; it goes on without the page.
 */

export interface Installing { percent: number | null; error: string | null }
interface Job extends Installing { stop: AbortController }
const jobs = new Map<string, Job>();
/** What goes on for an agent, or how its last try failed; null: nothing to tell. */
export const installing = (id: string): Installing | null => { const j = jobs.get(id); return j ? { percent: j.percent, error: j.error } : null; };

/** What reaches outside, so a test can stand in for it. */
export const outsideInstall = {
  get: (url: string, signal: AbortSignal) => fetch(url, { signal, redirect: 'follow' }),
  /** Runs the text of Claude Code's installer. */
  claude: (script: string): ChildProcess => {
    const p = spawn('/bin/bash', ['-s'], { env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, cwd: homedir(), detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin!.on('error', () => undefined); p.stdin!.end(script);
    return p;
  },
};

function begin(id: string, work: (j: Job) => Promise<void>, done: () => void): void {
  if (config.observe) return;
  const was = jobs.get(id);
  if (was && !was.error) return;
  const j: Job = { percent: 0, error: null, stop: new AbortController() };
  jobs.set(id, j);
  work(j).then(() => { if (jobs.get(id) === j) jobs.delete(id); }, (e: Error) => {
    if (jobs.get(id) !== j) return;
    if (j.stop.signal.aborted) { jobs.delete(id); return; }
    log.warn(`installing ${id}: ${e.message}`, { cause: (e.cause as Error | undefined)?.message });
    j.error = e.message === 'fetch failed' || e.name === 'TypeError' ? tr('agentInstall.noConnection') : e.message;
  }).finally(done);
}
export function stopInstall(id: string): void { const j = jobs.get(id); if (!j) return; jobs.delete(id); j.stop.abort(); }

// ----- an agent of a plugin -----

/** This Mac's own kind, also when LazyWhale's Node is the Intel one. */
export const packageOf = (i: AgentInstall): AgentPackage => (process.arch === 'arm64' ? i.arm64 : i.x64);
/** Where a plugin finds the agent LazyWhale got for it, before any other place: <its data folder>/bin/<name>. */
export const binOf = (dir: string, id: string) => join(dir, 'bin', id);

/** `dir`: the plugin's data folder. `done`: it ended, well or not. */
export function installAgent(id: string, i: AgentInstall, dir: string, done: () => void): void {
  begin(id, (j) => fetchAgent(id, i, dir, j), done);
}
async function fetchAgent(id: string, i: AgentInstall, dir: string, j: Job): Promise<void> {
  const p = packageOf(i), { signal } = j.stop, home = join(dir, 'program'), to = join(home, i.version), part = `${to}.part`;
  await rm(part, { recursive: true, force: true });
  await mkdir(part, { recursive: true, mode: 0o700 });
  try {
    const file = join(part, '.download'), [kind, sum] = p.integrity.split(/-(.*)/s) as [string, string], hash = createHash(kind);
    const r = await outsideInstall.get(p.url, signal);
    if (!r.ok || !r.body) throw new Error(tr('agentInstall.theServerAnswered', { status: r.status }));
    let got = 0;
    const count = new Transform({ transform(c: Buffer, _e, cb) {
      got += c.length; hash.update(c);
      // Unpacking is the last bit.
      j.percent = Math.min(97, Math.floor((got / p.bytes) * 97));
      // Never more than it should be: a wrong answer does not fill the disk.
      if (got > p.bytes) cb(new Error(tr('agentInstall.notTheExpectedFile'))); else cb(null, c);
    } });
    await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(file, { mode: 0o600 }), { signal });
    if (hash.digest('base64') !== sum) throw new Error(tr('agentInstall.notTheExpectedFile'));
    // macOS's tar reads .zip too, and keeps what it unpacks inside the folder.
    const t = await run('/usr/bin/tar', ['-xf', file, '-C', part], { timeoutMs: 300_000, signal });
    if (t.code !== 0) throw new Error(tr('agentInstall.itCouldNotBeUnpacked', { why: t.stderr.trim().slice(0, 200) }));
    await rm(file);
    let bin = join(part, p.file);
    if (bin.endsWith('.br')) {
      const plain = bin.slice(0, -3);
      await pipeline(createReadStream(bin), createBrotliDecompress(), createWriteStream(plain), { signal });
      await rm(bin); bin = plain;
    }
    if (!(await stat(bin).catch(() => null))?.isFile()) throw new Error(tr('agentInstall.notTheExpectedFile'));
    await chmod(bin, 0o755);
    signal.throwIfAborted();
    await rm(to, { recursive: true, force: true });
    await rename(part, to);
    // The link is changed last and in one step: until then the one before is used.
    const link = binOf(dir, id), rel = join('..', 'program', i.version, bin.slice(part.length + 1));
    await mkdir(dirname(link), { recursive: true, mode: 0o700 });
    await rm(`${link}.new`, { force: true });
    await symlink(rel, `${link}.new`);
    await rename(`${link}.new`, link);
    j.percent = 100;
  } finally { await rm(part, { recursive: true, force: true }); }
}

// ----- Claude Code -----

export const CLAUDE_INSTALL = { url: 'https://claude.ai/install.sh', by: 'curl -fsSL https://claude.ai/install.sh | bash', bytes: 340_000_000 };
/** The installer puts its download here while it comes in. */
const downloads = () => join(homedir(), '.claude', 'downloads');
async function newest(dir: string, since: number): Promise<number> {
  let n = 0;
  for (const f of await readdir(dir).catch(() => [])) { const s = await stat(join(dir, f)).catch(() => null); if (s?.isFile() && s.mtimeMs >= since) n = Math.max(n, s.size); }
  return n;
}
export function installClaude(done: () => void): void {
  begin('claude', async (j) => {
    const { signal } = j.stop, r = await outsideInstall.get(CLAUDE_INSTALL.url, signal);
    // It sends on to another address of theirs; anything else is not run. (Empty: a stand-in in a test.)
    if (r.url && !/^https:\/\/([a-z0-9-]+\.)*(claude\.ai|claude\.com|anthropic\.com)\//.test(r.url)) throw new Error(tr('agentInstall.notFromItsMaker'));
    const script = r.ok ? await r.text() : '';
    // An address that is not open in this country answers with a page, not with the script.
    if (!script.startsWith('#!')) throw new Error(tr('agentInstall.claudeIsNotToBeHad'));
    const at = Date.now() - 1000;
    const timer = setInterval(() => { void newest(downloads(), at).then((n) => { j.percent = Math.max(j.percent ?? 0, Math.min(97, Math.floor((n / CLAUDE_INSTALL.bytes) * 97))); }); }, 1000);
    try {
      await new Promise<void>((ok, no) => {
        const p = outsideInstall.claude(script);
        let said = '';
        const hear = (d: unknown) => { said = (said + String(d)).slice(-2000); };
        p.stdout?.on('data', hear); p.stderr?.on('data', hear);
        // Its own process group: the download it started ends with it.
        const stop = () => { try { process.kill(-p.pid!, 'SIGTERM'); } catch { /* it has ended */ } };
        const late = setTimeout(stop, 30 * 60_000);
        signal.addEventListener('abort', stop, { once: true });
        p.on('error', no);
        p.on('close', (code) => {
          clearTimeout(late); signal.removeEventListener('abort', stop);
          // eslint-disable-next-line no-control-regex
          const last = said.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().split('\n').pop()?.trim().slice(0, 240);
          if (code === 0 && existsSync(config.claude)) ok(); else no(new Error(last || tr('agentInstall.theInstallerStopped', { code: String(code) })));
        });
      });
    } finally { clearInterval(timer); }
  }, done);
}
