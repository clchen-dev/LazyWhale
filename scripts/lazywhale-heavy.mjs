#!/usr/bin/env node
/*
 * lazywhale-heavy: builds and test runs on this Mac take turns.
 *
 *   lazywhale-heavy [--task M-12] -- <command> [args…]     wait for a turn, run the command, exit with its exit code
 *   lazywhale-heavy --status                               who runs and who waits
 *
 * Several task sessions on one machine each compile and run tests in their own worktree; three at once make all of them
 * slow and the machine unusable. Each run takes a ticket (a file) in LazyWhale's data folder, and runs when it is among the
 * first N tickets (N is the "heavy runs at once" setting, written by LazyWhale to the `limit` file; 1 when there is none).
 * A ticket whose process is gone is dropped by whoever looks next, so a killed run never blocks the line. When a run
 * ends, a note is left in `done/` for LazyWhale, which tells the task's session if it is at rest by then.
 *
 * It needs nothing from LazyWhale to work: no server, no package. The folder is $LAZYWHALE_HEAVY_DIR, or heavy/ in LazyWhale's data
 * folder ($LAZYWHALE_DATA, default ~/.local/state/lazywhale). A command started from inside a heavy run runs at once (the turn
 * is already taken). One argument after `--` is a shell command line; several are a program and its arguments, and
 * leading NAME=value words set its environment.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The older names of its settings (a task started before the update still exports them).
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('MOSS_')) process.env[`LAZYWHALE_${k.slice(5)}`] ??= v;

const DIR = process.env.LAZYWHALE_HEAVY_DIR || join(process.env.LAZYWHALE_DATA || join(homedir(), '.local', 'state', 'lazywhale'), 'heavy');
const DONE = join(DIR, 'done');
const POLL_MS = Number(process.env.LAZYWHALE_HEAVY_POLL_MS) || 2000;

const argv = process.argv.slice(2);
const cut = argv.indexOf('--');
const opts = cut < 0 ? argv : argv.slice(0, cut);
let command = cut < 0 ? [] : argv.slice(cut + 1);
const opt = (name) => { const i = opts.indexOf(name); return i >= 0 ? opts[i + 1] : undefined; };

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const limit = () => { try { const n = parseInt(readFileSync(join(DIR, 'limit'), 'utf8'), 10); return n >= 1 ? n : 1; } catch { return 1; } };
/** The line, oldest first. Tickets of processes that are gone are removed on the way. */
function line() {
  const out = [];
  let names = [];
  try { names = readdirSync(DIR).filter((f) => /^\d+-\d+\.json$/.test(f)).sort(); } catch { return out; }
  for (const name of names) {
    let t;
    // Half-written or already taken away by its owner: not in the line.
    try { t = JSON.parse(readFileSync(join(DIR, name), 'utf8')); } catch { continue; }
    if (!alive(t.pid)) { try { unlinkSync(join(DIR, name)); } catch { /* someone else did */ } continue; }
    out.push({ ...t, name });
  }
  return out;
}
const mins = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? 'under a minute' : `${m} min`; };
const who = (t) => `${t.task || 'someone'}: ${String(t.cmd).slice(0, 80)}`;

if (opts.includes('--status')) {
  const l = line(); const n = limit();
  console.log(`heavy runs: at most ${n} at once`);
  if (!l.length) console.log('  nothing runs, nothing waits');
  l.forEach((t, i) => console.log(`  ${i < n && t.startedAt ? 'running' : 'waiting'}  ${who(t)}  (${mins(Date.now() - Date.parse(t.startedAt || t.at))})`));
  process.exit(0);
}
if (opts.includes('--help') || opts.includes('-h') || !command.length) {
  console.error('usage: lazywhale-heavy [--task M-12] -- <command> [args…]   |   lazywhale-heavy --status');
  process.exit(command.length ? 0 : 2);
}

// NAME=value words in front of the program are its environment.
const env = { ...process.env, LAZYWHALE_HEAVY: '1' };
while (command.length > 1 && /^[A-Za-z_]\w*=/.test(command[0])) { const w = command.shift(); env[w.slice(0, w.indexOf('='))] = w.slice(w.indexOf('=') + 1); }
const asShell = command.length === 1 && /[\s|&;<>$`"'()]/.test(command[0]);
const cmdText = command.join(' ');
const task = opt('--task') || process.env.LAZYWHALE_TASK || /\/(M-\d+)(?:\/|$)/.exec(`${process.cwd()}/`)?.[1] || null;

let child = null;
let ticket = null;
const drop = () => { if (ticket) { try { unlinkSync(join(DIR, ticket.name)); } catch { /* gone */ } ticket = null; } };
function run() {
  child = asShell ? spawn(process.env.SHELL || '/bin/sh', ['-c', command[0]], { stdio: 'inherit', env }) : spawn(command[0], command.slice(1), { stdio: 'inherit', env });
  return new Promise((done) => {
    child.on('error', (e) => { console.error(`lazywhale-heavy: could not start ${command[0]}: ${e.message}`); done(127); });
    child.on('exit', (code, signal) => done(signal ? 128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }[signal] ?? 1) : code ?? 1));
  });
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => {
  // While it runs, the command gets the signal and its exit ends this. While it waits, the place in the line is given up.
  if (child) { try { child.kill(sig); } catch { /* already gone */ } return; }
  drop();
  process.exit(128 + { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }[sig]);
});

// Already inside a heavy run (a test script that calls this again): the turn is taken, just run.
if (process.env.LAZYWHALE_HEAVY === '1') process.exit(await run());

mkdirSync(DONE, { recursive: true });
const at = new Date();
ticket = { name: `${String(at.getTime()).padStart(15, '0')}-${process.pid}.json`, task, cmd: cmdText, cwd: process.cwd(), pid: process.pid, at: at.toISOString(), startedAt: null };
const save = () => { const tmp = join(DIR, `.${ticket.name}.tmp`); const { name, ...body } = ticket; writeFileSync(tmp, JSON.stringify(body)); renameSync(tmp, join(DIR, name)); };
save();

let said = '';
for (;;) {
  const l = line();
  const i = l.findIndex((t) => t.name === ticket.name);
  // The ticket was removed from outside (the folder was cleared): take a new place rather than wait forever.
  if (i < 0) { save(); continue; }
  if (i < limit()) break;
  const ahead = l.slice(0, i);
  const now = `lazywhale-heavy: waiting for a turn (${ahead.length} ahead, at most ${limit()} at once): ${ahead.map(who).join(' | ')}`;
  if (now !== said) { console.error(now); said = now; }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
ticket.startedAt = new Date().toISOString();
save();
const waited = Date.parse(ticket.startedAt) - at.getTime();
if (said) console.error(`lazywhale-heavy: its turn after ${mins(waited)}, running: ${cmdText.slice(0, 120)}`);
const code = await run();
const { name, ...body } = ticket;
try { writeFileSync(join(DONE, name), JSON.stringify({ ...body, endedAt: new Date().toISOString(), code })); } catch { /* LazyWhale just is not told */ }
drop();
process.exit(code);
