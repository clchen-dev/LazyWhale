/*
 * The log (app/server/src/core/log.ts): a line of a module and of a real plugin in its own process, with the plugin, the call
 * and its task; secrets masked; one that writes without end cut off; days put away after a week; what the reader filters.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { config } = await import('../../src/config.ts');
const dir = join(config.dataDir, 'logs');
const root = join(config.dataDir, 'p');
const printed: string[] = [];
for (const k of ['warn', 'error'] as const) console[k] = (...a: unknown[]) => { printed.push(a.join(' ')); };
const { KEEP_DAYS, PER_MINUTE, flushLogs, fromFastify, logger, pruneLogs, readLogs } = await import('../../src/core/log.ts');

// 1. A module's line: words, data, the error caught.
const log = logger('memory');
log.info('started', { notes: 3 });
log.warn('a note was not saved:', new Error('disk full'));
log.error(new Error('broken'));
log.warn('for', 'M-1');
const mine = await readLogs({ from: 'memory' });
assert.deepEqual(mine.map((l) => [l.level, l.text]), [['warn', 'for M-1'], ['error', 'broken'], ['warn', 'a note was not saved: disk full'], ['info', 'started']], 'the newest first');
assert.deepEqual(mine[3]!.data, { notes: 3 });
assert.match(String(mine[2]!.data!.error), /disk full[\s\S]*logs\.mts/, 'the error with where it happened');
assert.equal((await readLogs({ from: 'memory', problems: true })).length, 3, 'problems leave notes out');
assert.ok(printed.some((l) => l.startsWith('[memory] a note was not saved: disk full')) && !printed.some((l) => l.includes('started')), 'warnings are printed as well, notes are not');

// 2. What must not be in it, and what cannot be written out.
const key = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
log.warn(`refused ${key}`, { header: { auth: key }, big: 'x'.repeat(20_000) });
const round: Record<string, unknown> = {}; round.me = round;
log.warn('round', round);
const [r, masked] = await readLogs({ from: 'memory', limit: 2 });
assert.deepEqual(r!.data, { data: 'could not be written out' });
assert.ok(!JSON.stringify(masked).includes(key.slice(4)) && masked!.text.includes('…hidden…'), 'a token is masked in the text and in the data');
assert.ok(JSON.stringify(masked).length < 10_000, 'and a long line is cut');
const file = join(dir, readdirSync(dir)[0]!);
assert.ok(!readFileSync(file, 'utf8').includes(key) && !printed.join('\n').includes(key));
assert.equal(statSync(file).mode & 0o777, 0o600, 'only you can read it');

// 3. Without end: cut off, and only for the one that does it.
for (let i = 0; i < PER_MINUTE * 5; i++) logger('noisy').info(`line ${i}`);
logger('calm').info('still heard');
const noisy = (await readLogs({ from: 'noisy', limit: 5000 })).length;
assert.ok(noisy >= PER_MINUTE && noisy <= PER_MINUTE * 2 + 1, `${noisy} lines of a noisy one`);
assert.equal((await readLogs({ from: 'calm' })).length, 1);

// 4. Old days go; a broken line does not stop the reader; older days follow the newer.
const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
writeFileSync(join(dir, `${day(1)}.jsonl`), `{broken\n${JSON.stringify({ at: day(1), level: 'info', from: 'calm', text: 'yesterday' })}\n`);
writeFileSync(join(dir, `${day(KEEP_DAYS + 1)}.jsonl`), '{}\n');
assert.equal(pruneLogs(), 1);
assert.ok(!existsSync(join(dir, `${day(KEEP_DAYS + 1)}.jsonl`)));
assert.deepEqual((await readLogs({ from: 'calm' })).map((l) => l.text), ['still heard', 'yesterday']);

// 5. What the web server says of a request that failed: without what the address asked for.
fromFastify(JSON.stringify({ level: 50, msg: 'boom', err: { stack: 'Error: boom\n at x' }, req: { method: 'GET', url: '/api/x?key=abc' } }));
assert.deepEqual((await readLogs({ from: 'web' }))[0]!.data, { error: 'Error: boom\n at x', request: 'GET /api/x' });

// 6. Two plugins in one process: each line under its own, with the call and the task.
const plugin = (name: string, code: string) => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.0' }, lazywhale: { id: `test.${name}`, displayName: { en: name, zh: name }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStart'], contributes: { commands: ['say'], tools: [{ name: `${name}_tool`, title: name, description: name, inputSchema: { type: 'object', properties: {} } }] } } }));
  writeFileSync(join(root, name, 'index.ts'), `import { definePlugin } from '@lazywhale/plugin-sdk';\nexport default definePlugin({ activate(ctx) {\n${code}\n} });\n`);
};
for (const n of ['one', 'two']) plugin(n, `
  ctx.log.info('up');
  ctx.commands.handle('say', async () => { await new Promise((r) => setTimeout(r, 30)); console.warn('from the console of %s', '${n}'); setTimeout(() => { ctx.log.info('later'); }, 50); return 1; });
  ctx.tools.handle('${n}_tool', () => { ctx.log.warn('not read', { channel: 'C1', error: new Error('429') }); return 'x'; });`);
const x = await import('../../src/core/extensions.ts');
x.loadExtensions({ roots: [{ dir: root, builtIn: false }] });
x.startExtensions();
await Promise.all(['one', 'two'].map((n) => x.runCommand(`test.${n}`, 'say', null)));
await x.runTool('one_tool', {}, { task: 'M-7' });
await new Promise((ok) => setTimeout(ok, 200));
for (const n of ['one', 'two']) {
  const l = await readLogs({ from: `test.${n}` });
  assert.deepEqual(l.filter((y) => y.text !== 'not read').map((y) => [y.level, y.text, y.call]).sort(), [['info', 'later', undefined], ['info', 'up', 'start'], ['warn', `from the console of ${n}`, 'command say']], `${n}: a timer that outlives its call is not put down to it`);
}
const t = (await readLogs({ from: 'test.one' })).find((l) => l.text === 'not read')!;
assert.deepEqual([t.call, t.task, t.data!.channel], ['tool one_tool', 'M-7', 'C1']);
assert.match(String(t.data!.error), /^Error: 429/);
await x.stopExtensions();
await flushLogs();
console.log('logs: all passed');
process.exit(0);
