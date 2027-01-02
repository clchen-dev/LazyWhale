#!/usr/bin/env node
/**
 * Runs the tests (npm test in app/, or node scripts/test.mjs), several at once. Each one is a program of its own (`<module>/test/**\/<name>.mts`) that fails by
 * exiting with an error, on a throwaway home, data folder, memory folder, tasks' folder and tmux socket: never on the
 * real ones.
 *
 *   npm test                    what changed since each test last passed
 *   npm test -- --all           every test (before an update, a release or a pull request)
 *   npm test -- cron gate       a plugin, an area (the folder under test/) or single tests, by name
 *   npm test -- --list          which tests there are, by area, with the time each took
 *   npm test -- -v route        with what the test prints
 *   npm test -- --jobs 4        at most four at once
 *   npm test -- --all --except a,b   without these
 *
 * What a test needs beyond that it says itself, in one comment that starts a line:
 *
 *   // needs: {"config": {"signals": {"notify": false}}, "env": {"LAZYWHALE_RUNNING": "0"}, "claude": "fake", "limit": 120}
 *
 *   config  the whole lazywhale.json for this test ("$T" is its throwaway folder)
 *   env     more environment
 *   claude  "fake": a path in its folder where the test writes a stand-in; any other text: that path. Default: a
 *           program that always fails, so no test starts a real one by accident
 *   limit   seconds it may take (60)
 *
 * "What changed" goes by content, not by git: for every test the files it can reach (its imports, theirs, and files named
 * in them) are hashed, and the hash is kept when it passes. What cannot be seen that way is why --all exists.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..'), APP = join(ROOT, 'app');
const MEMO = join(APP, 'node_modules', '.cache', 'lazywhale-tests.json');
const DEFAULT_CONFIG = { me: { slackUserId: 'U0ME' }, signals: { notify: false } };
const SKIP = new Set(['node_modules', 'dist', '.git', 'lib', 'fixtures']);

// ---------- what to run ----------
const args = process.argv.slice(2);
const flag = (...names) => { const i = args.findIndex((a) => names.includes(a)); if (i < 0) return false; args.splice(i, 1); return true; };
const value = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const all = flag('--all'), list = flag('--list'), verbose = flag('-v', '--verbose');
const except = (value('--except') ?? '').split(',').filter(Boolean);
const jobs = Number(value('--jobs') ?? Math.max(2, availableParallelism() - 1));
if (!(jobs >= 1)) die('--jobs needs a number');
const odd = args.find((a) => a.startsWith('-'));
if (odd) die(`unknown option ${odd}`);

const tests = find();
const left = except.length ? pick(except) : [];
const wanted = (args.length ? pick(args) : tests).filter((t) => !left.includes(t));
const memo = readMemo();

if (list) {
  for (const area of [...new Set(wanted.map((t) => t.area))]) {
    console.log(`\n${area}`);
    for (const t of wanted.filter((x) => x.area === area)) console.log(`  ${t.name.padEnd(22)} ${memo[t.name]?.ms ? `${(memo[t.name].ms / 1000).toFixed(1)} s` : ''}`);
  }
  process.exit(0);
}

const reach = reacher();
for (const t of wanted) t.hash = reach(t);
const due = all || args.length ? wanted : wanted.filter((t) => memo[t.name]?.hash !== t.hash);
if (!due.length) { console.log(`nothing changed since the ${wanted.length} tests last passed (npm test -- --all runs them anyway)`); process.exit(0); }
// The longest first, so that none of them is left over at the end; a test never timed counts as long.
due.sort((a, b) => (memo[b.name]?.ms ?? 1e6) - (memo[a.name]?.ms ?? 1e6));

// ---------- run them ----------
const began = Date.now();
const running = new Map();
const results = [];
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { for (const r of running.values()) clean(r); process.exit(130); });
console.log(`${due.length} of ${tests.length} tests, ${Math.min(jobs, due.length)} at once`);
await Promise.all(Array.from({ length: Math.min(jobs, due.length) }, async () => { for (let t; (t = due.shift());) await one(t); }));

const failed = results.filter((r) => r.code !== 0);
const slow = results.filter((r) => r.ms > 10_000).sort((a, b) => b.ms - a.ms).slice(0, 5);
console.log();
if (slow.length) console.log(`slowest: ${slow.map((r) => `${r.t.name} ${(r.ms / 1000).toFixed(0)} s`).join(', ')}`);
console.log(`passed ${results.length - failed.length}, failed ${failed.length}${failed.length ? `: ${failed.map((r) => r.t.name).join(' ')}` : ''} (${((Date.now() - began) / 1000).toFixed(0)} s)`);
process.exit(failed.length ? 1 : 0);

async function one(t) {
  // Not in /tmp: agents may write there, and a test that checks they cannot write elsewhere looks at its home.
  const T = mkdtempSync(join(tmpdir(), 'lw-'));
  const run = { T, sock: `lazywhale-test-${t.name}-${basename(T)}`, child: undefined };
  running.set(t.name, run);
  for (const d of ['home', 'data', 'memory', 'bin', 'tmp']) mkdirSync(join(T, d));
  const needs = needsOf(t);
  const config = JSON.parse(JSON.stringify(needs.config ?? DEFAULT_CONFIG).replaceAll('$T', T));
  // The numbers in use are read from the tasks' folder: never from this computer's own.
  config.workspace ??= { taskRoot: join(T, 'tasks') };
  writeFileSync(join(T, 'config.json'), JSON.stringify(config));
  const env = {
    ...process.env, HOME: join(T, 'home'), TMPDIR: join(T, 'tmp'),
    LAZYWHALE_DATA: join(T, 'data'), LAZYWHALE_MEMORY: join(T, 'memory'), LAZYWHALE_TMUX: run.sock, LAZYWHALE_CONFIG: join(T, 'config.json'),
    LAZYWHALE_CLAUDE: needs.claude === 'fake' ? join(T, 'bin', 'fake-claude') : needs.claude ?? '/usr/bin/false', LAZYWHALE_SYSTEM_LANG: 'en',
    ...needs.env,
  };
  for (const k of ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_CONFIG_DIR', 'TMUX', 'NODE_ENV']) delete env[k];
  const limit = (needs.limit ?? 60) * 1000;
  const start = Date.now();
  let out = '';
  const code = await new Promise((done) => {
    const child = run.child = spawn(process.execPath, [join(APP, 'node_modules/tsx/dist/cli.mjs'), t.file], { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const timer = setTimeout(() => { out += `\nstopped: it took more than ${limit / 1000} s`; stop(child); setTimeout(() => done(124), 1000).unref(); }, limit);
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
    child.on('error', (e) => { out += e.message; clearTimeout(timer); done(1); });
    // 'exit', not 'close': a program the test left running may hold its output open.
    child.on('exit', (c, sig) => { clearTimeout(timer); setTimeout(() => done(c ?? (sig ? 1 : 0)), 20); });
  });
  const ms = Date.now() - start;
  clean(run);
  running.delete(t.name);
  results.push({ t, code, ms });
  // Kept after every test, so that a run that is stopped does not lose what has passed.
  memo[t.name] = code === 0 ? { ms, hash: t.hash } : { ms: memo[t.name]?.ms ?? ms };
  saveMemo();
  console.log(`${code === 0 ? 'ok   ' : 'FAIL '} ${t.name.padEnd(22)} ${(ms / 1000).toFixed(1)} s${code ? `  (exit ${code})  ${t.rel}` : ''}`);
  if (code || verbose) console.log(out.trimEnd().split('\n').filter((l) => verbose || !l.startsWith('    at ')).slice(verbose ? 0 : -30).map((l) => `      ${l}`).join('\n'));
}

function stop(child) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }

/** Ends whatever a test left behind (its group, its tmux, programs started from its folder) and removes its folder. */
function clean({ T, sock, child }) {
  if (child?.pid) stop(child);
  try { execFileSync('tmux', ['-L', sock, 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
  try {
    for (const line of execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 32e6 }).split('\n')) {
      const pid = Number(line.trim().split(' ')[0]);
      if (line.includes(`${T}/`) && pid && pid !== process.pid) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    }
  } catch { /* no ps: nothing to look at */ }
  try { rmSync(T, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { console.warn(`left behind: ${T} (${e.code})`); }
}

// ---------- the tests there are ----------
function find() {
  const found = [];
  const walk = (dir, area) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(join(dir, e.name), e.name); } else if (e.name.endsWith('.mts')) {
        const file = join(dir, e.name);
        found.push({ name: basename(e.name, '.mts'), area, file, rel: relative(ROOT, file) });
      }
    }
  };
  const homes = ['server', 'web', 'desktop', 'shared'].map((d) => [join('app', d), d]);
  for (const group of ['plugins', 'app/packages']) for (const e of readdirSync(join(ROOT, group), { withFileTypes: true })) if (e.isDirectory()) homes.push([join(group, e.name), e.name]);
  for (const [dir, area] of homes) if (existsSync(join(ROOT, dir, 'test'))) walk(join(ROOT, dir, 'test'), area);
  const twice = found.find((t, i) => found.findIndex((x) => x.name === t.name) !== i);
  if (twice) die(`two tests are called ${twice.name}`);
  return found;
}

function pick(names) {
  const out = new Set();
  for (const n of names) {
    const path = resolve(ROOT, n);
    const hit = tests.filter((t) => t.name === n || t.area === n || `${t.area}/${t.name}` === n || t.rel.startsWith(`${n}/`) || t.file === path);
    if (!hit.length) die(`no test, area or plugin is called ${n} (npm test -- --list shows them)`);
    for (const t of hit) out.add(t);
  }
  return [...out];
}

function needsOf(t) {
  const line = /^\/\/ needs: (.*)$/m.exec(readFileSync(t.file, 'utf8'))?.[1];
  if (!line) return {};
  let needs;
  try { needs = JSON.parse(line); } catch (e) { die(`${t.rel}: its "needs" line is not JSON (${e.message})`); }
  const unknown = Object.keys(needs).find((k) => !['config', 'env', 'claude', 'limit'].includes(k));
  if (unknown) die(`${t.rel}: unknown need "${unknown}"`);
  return needs;
}

// ---------- what a test depends on ----------
function reacher() {
  const files = new Map(); // file → { hash, next }
  const CODE = new Set(['.ts', '.mts', '.tsx', '.mjs', '.cjs', '.js']);
  const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
  const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
  const under = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (SKIP.has(e.name) && e.name !== 'lib' || e.name === 'test' ? [] : e.isDirectory() ? under(join(dir, e.name)) : [join(dir, e.name)]));
  const aliases = new Map();
  for (const group of ['app/packages', 'plugins']) for (const n of readdirSync(join(ROOT, group))) {
    try { const p = JSON.parse(readFileSync(join(ROOT, group, n, 'package.json'), 'utf8')); aliases.set(p.name, join(ROOT, group, n)); } catch { /* not a package */ }
  }
  for (const n of ['shared', 'server', 'web']) try { aliases.set(JSON.parse(readFileSync(join(APP, n, 'package.json'), 'utf8')).name, join(APP, n)); } catch { /* none */ }
  // Loaded by looking into a folder, not by an import.
  const byFolder = [
    [/\/server\/src\/languages\.ts$/, ['languages']],
    [/\/server\/src\/themes\.ts$/, ['app/themes', 'app/web/src/styles.css']],
  ];
  function look(file) {
    const known = files.get(file);
    if (known) return known;
    const text = readFileSync(file);
    const entry = { hash: createHash('sha1').update(text).digest('hex'), next: new Set() };
    files.set(file, entry);
    if (!CODE.has(extname(file))) return entry;
    const add = (p) => { if (isFile(p)) entry.next.add(p); else if (isDir(p) && p.startsWith(ROOT + sep)) for (const f of under(p)) entry.next.add(f); };
    const code = text.toString().replace(/^\s*import type [^;]*;/gm, '').replace(/^\s*(\/\/|\*).*$/gm, '');
    for (const [, s] of code.matchAll(/['"`]([^'"`\n$]{2,200})['"`]/g)) {
      if (s.startsWith('./') || s.startsWith('../')) {
        const p = resolve(dirname(file), s);
        // A folder that holds the whole project, or half of it, says nothing about what is read there.
        if (ROOT.startsWith(p) || [APP, join(APP, 'server'), join(APP, 'web'), join(APP, 'server/src'), join(ROOT, 'plugins')].includes(p)) continue;
        add(p); for (const e of ['.ts', '.tsx', '/index.ts']) add(p + e);
      } else if (/^@/.test(s)) {
        const pkg = s.split('/').slice(0, 2).join('/');
        if (aliases.has(pkg)) for (const f of under(aliases.get(pkg))) entry.next.add(f);
      } else if (/^(app|plugins|scripts|docs|languages)\/./.test(s)) { const p = join(ROOT, s); if (isFile(p)) add(p); }
    }
    for (const [re, dirs] of byFolder) if (re.test(file)) for (const d of dirs) add(join(ROOT, d));
    return entry;
  }
  const common = createHash('sha1');
  for (const f of ['app/package-lock.json', 'scripts/test.mjs']) if (isFile(join(ROOT, f))) common.update(readFileSync(join(ROOT, f)));
  const base = common.digest('hex');
  return (t) => {
    const seen = new Set(), todo = [t.file];
    // Plugins are found by looking into their folder: a test that starts them depends on every one.
    if (/loadExtensions|startPlugins|discover\(/.test(readFileSync(t.file, 'utf8'))) for (const d of ['plugins', 'app/packages']) todo.push(...under(join(ROOT, d)));
    for (let f; (f = todo.pop());) { if (seen.has(f)) continue; seen.add(f); todo.push(...look(f).next); }
    const h = createHash('sha1').update(base);
    for (const f of [...seen].sort()) h.update(`${relative(ROOT, f)} ${files.get(f).hash}\n`);
    t.reaches = seen.size;
    return h.digest('hex');
  };
}

function readMemo() { try { return JSON.parse(readFileSync(MEMO, 'utf8')); } catch { return {}; } }
function saveMemo() {
  mkdirSync(dirname(MEMO), { recursive: true });
  writeFileSync(`${MEMO}.${process.pid}`, JSON.stringify(memo, null, 1));
  renameSync(`${MEMO}.${process.pid}`, MEMO);
}
function die(text) { console.error(text); process.exit(2); }
