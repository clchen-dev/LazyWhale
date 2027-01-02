/*
 * A compaction in the middle of a turn: Claude Code starts the session again (SessionStart, source "compact") and the
 * same turn goes on, so the session still works. Any other start leaves it idle.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ npx tsx app/server/test/sessions/compacthook.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const s = await import('../../src/sessions.ts');
db.prepare("INSERT INTO sessions (id, role, cwd, state, title, created_at, updated_at) VALUES ('s-1', 'worker', '/nonexistent', 'working', 's', ?, ?)").run(now(), now());
await s.onHook('SessionStart', { session_id: 's-1', source: 'compact' });
assert.equal(s.getSession('s-1')!.state, 'working');
await s.onHook('SessionStart', { session_id: 's-1', source: 'resume' });
assert.equal(s.getSession('s-1')!.state, 'idle');
console.log('ok  a compaction does not make a working session look idle');
process.exit(0);
