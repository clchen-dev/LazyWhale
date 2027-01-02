/*
 * Stop in a task's conversation (sessions.ts interrupt): Escape reaches the session's window, and the page hears that it
 * stopped within seconds, not after the 20 s a quiet session gets.
 * 1. It stops: idle at once.
 * 2. It goes on (a message that waited starts the next turn): still working.
 * 3. It asks something: still working, left to the usual look.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ npx tsx app/server/test/sessions/stopnow.mts   (writes its own stand-in session)
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const D = process.env.LAZYWHALE_DATA, SOCK = process.env.LAZYWHALE_TMUX;
if (!D || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(D)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { db, now } = await import('../../src/db.ts');
const { tmuxBase } = await import('../../src/tmux.ts');
const s = await import('../../src/sessions.ts');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 10_000) { for (const end = Date.now() + ms; !f(); await wait(50)) if (Date.now() > end) throw new Error(`timed out: ${what}`); }

// Draws the spinner line; on Escape it draws what `after` says instead.
writeFileSync(join(D, 'fake.mjs'), `
import { writeFileSync } from 'node:fs';
const [name, after] = process.argv.slice(2);
const draw = (l) => process.stdout.write('\\x1b[H' + l + '\\x1b[K\\r\\n\\u276f \\x1b[K');
draw('\\u273b Wandering\\u2026 (4s)'); process.stdin.setRawMode(true); writeFileSync('${D}/' + name + '.up', '');
process.stdin.on('data', (d) => { if (d.toString() === '\\x1b') { writeFileSync('${D}/' + name + '.esc', ''); draw(after); } });
`);
const start = async (name: string, after: string) => {
  execFileSync('tmux', [...tmuxBase, 'new-session', '-d', '-s', name, '-n', 'c', '-x', '100', '-y', '20', process.execPath, join(D, 'fake.mjs'), name, after]);
  db.prepare("INSERT INTO sessions (id, task, cwd, state, title, target, created_at, updated_at) VALUES (?, NULL, '/tmp', 'working', 't', ?, ?, ?)").run(name, `${name}:c`, now(), now());
  await until(`${name} is up`, () => existsSync(join(D, `${name}.up`)));
};
const state = (id: string) => s.getSession(id)?.state;

await Promise.all([start('stops', 'Interrupted'), start('goes-on', '✻ Pondering… (1s)'), start('asks', 'Do you want to proceed?')]);
const t0 = Date.now();
await Promise.all(['stops', 'goes-on', 'asks'].map((id) => s.interrupt(id)));
await until('Escape in every window', () => ['stops', 'goes-on', 'asks'].every((id) => existsSync(join(D, `${id}.esc`))));
await until('idle', () => state('stops') === 'idle', 5000);
console.log(`ok  1. idle ${((Date.now() - t0) / 1000).toFixed(1)} s after Stop`);
await wait(7000 - (Date.now() - t0));
assert.equal(state('goes-on'), 'working');
console.log('ok  2. still at work: stays working');
assert.equal(state('asks'), 'working');
console.log('ok  3. asking: left to the usual look');
process.exit(0);
