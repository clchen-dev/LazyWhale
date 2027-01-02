/*
 * Exporting conversations (plugins/history, core/talkRead.ts), through the plugin in its own process and the routes the
 * page uses, on a throwaway data folder, transcripts folder and home:
 * 1. The check finds what looks like a password, and says so before anything is written.
 * 2. A zip in Downloads that only you can read, with a folder for each conversation: every message in order, across a
 *    /clear, with steps, their results, images and files; also the main chat's day and another agent's.
 * 3. No password in any file of it, while the check is on; with it off they are there, and the zip says so. The
 *    agent's own records only when asked for, and those without passwords too.
 * 4. A long conversation comes through whole, a long step is cut in the page to read and whole in the JSON.
 * 5. A cancelled one leaves nothing; one at a time; an unknown one is refused; Downloads that cannot be written.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx plugins/history/test/talkexport.mts   (sets its own HOME and LAZYWHALE_CLAUDE_PROJECTS)
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-export-')));
process.env.HOME = tmp; // the Downloads folder of this test
process.env.LAZYWHALE_CLAUDE_PROJECTS = join(tmp, 'projects');
const downloads = join(tmp, 'Downloads'), dir = join(tmp, 'projects', '-t');
mkdirSync(downloads); mkdirSync(dir, { recursive: true });
const { db } = await import('../../../app/server/src/db.ts');
const { config } = await import('../../../app/server/src/config.ts');
const k = await import('../../../app/server/src/core/conversations.ts');
const x = await import('../../../app/server/src/core/extensions.ts');
const { setSettings } = await import('../../../app/server/src/settings.ts');
const { pluginRoutes } = await import('../../../app/server/src/core/pluginRoutes.ts');
const app = (await import('fastify')).default();
pluginRoutes(app);
setSettings({ lang: 'zh' });
const step = (t: string) => console.log(`ok  ${t}`);
interface State { job: { stage: string; done: number; total: number } | null; last: { name: string; bytes: number; conversations: number; hidden: number; missing: number; failed: string[]; own: boolean; gone: boolean } | null; failure: string | null; check: { key: string; done: number; total: number; found: number } | null }
async function cmd(name: string, args: object = {}) { const r = await app.inject({ method: 'POST', url: `/api/plugins/lazywhale.history/command/${name}`, payload: args }); return { status: r.statusCode, body: r.json() as State & { error?: string } }; }
async function until<T>(what: string, f: () => Promise<T>, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 40)); }
}
const finished = async () => { const s = await until('the export ends', async () => { const b = (await cmd('state')).body; return !b.job && b; }); assert.equal(s.failure, null); return s.last!; };
const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
let opened = 0;
const open = (name: string) => { const to = join(tmp, `open${++opened}`); mkdirSync(to); execFileSync('/usr/bin/ditto', ['-x', '-k', join(downloads, name), to]); return join(to, readdirSync(to)[0]!); };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (n: number, h = 12) => `2027-01-0${n}T${h}:00:00.000Z`;
const entry = (type: string, content: unknown, when: string, more = {}) => `${JSON.stringify({ type, timestamp: when, message: { role: type, content }, ...more })}\n`;
const task = (n: number, title: string, when: string) => db.prepare("INSERT INTO tasks (id, n, title, goal, summary, template, state, created_at, updated_at) VALUES (?, ?, ?, 'g', NULL, 'generic', 'running', ?, ?)").run(`M-${n}`, n, title, when, when);
const session = (n: number, t: string, transcript: string | null, when: string, executor = 'claude') => db.prepare("INSERT INTO sessions (id, task, cwd, state, title, transcript, executor, created_at, updated_at) VALUES (?, ?, '/t', 'idle', 's', ?, ?, ?, ?)").run(uuid(n), t, transcript, executor, when, when);
// Made here, so that no file of the repo holds anything that looks like one.
const token = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } };

try {
  const up = join(config.dataDir, 'uploads', '2027-01-01'); mkdirSync(up, { recursive: true });
  writeFileSync(join(up, 'abcdef012345.png'), Buffer.from(PNG, 'base64')); writeFileSync(join(up, 'abcdef012345-data-1.csv'), 'a,b\n');
  const a = join(dir, `${uuid(1)}.jsonl`), b = join(dir, `${uuid(2)}.jsonl`), c = join(dir, `${uuid(3)}.jsonl`);
  writeFileSync(a, [
    entry('user', `看这两个\n[Image: ${join(up, 'abcdef012345.png')}]\n[File: ${join(up, 'abcdef012345-data-1.csv')}]`, at(1)),
    entry('assistant', [{ type: 'thinking', thinking: 'SECRET THOUGHT' }, { type: 'text', text: '好的。' }], at(1)),
    entry('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: `curl -H "Authorization: Bearer ${token}" x`, description: 'Ask <x>' } }], at(1)),
    entry('user', [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: `token is ${token}\n\`\`\`\nfence` }, image] }], at(1)),
    entry('assistant', [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/x' } }], at(1)),
    entry('user', [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'no such file' }], at(1)),
    entry('user', 'side', at(1), { isSidechain: true }),
    entry('assistant', [{ type: 'text', text: 'first end' }], at(1)),
  ].join(''));
  writeFileSync(b, entry('user', 'after clear', at(2)) + entry('assistant', [{ type: 'text', text: 'done' }], at(2)));
  const many = 2500, long = 'z'.repeat(50_000);
  writeFileSync(c, entry('assistant', [{ type: 'tool_use', id: 'l', name: 'Bash', input: { command: 'long' } }], at(3)) + entry('user', [{ type: 'tool_result', tool_use_id: 'l', content: long }], at(3))
    + Array.from({ length: many }, (_, i) => entry(i % 2 ? 'assistant' : 'user', `line ${i} ${'w'.repeat(2000)}`, at(3))).join(''));
  task(1, '修复 a/b: "登录"?', at(1)); task(3, 'Long', at(3)); task(4, 'Long', at(3));
  session(1, 'M-1', a, at(1)); session(2, 'M-1', b, at(2)); session(3, 'M-3', c, at(3)); session(4, 'M-4', null, at(3), 'other');
  ['one', 'two'].forEach((t, i) => db.prepare('INSERT INTO session_messages (session, seq, role, text, at) VALUES (?, ?, ?, ?, ?)').run(uuid(4), i, i % 2 ? 'assistant' : 'user', t, at(3)));
  k.keepAll();
  for (const [n, f] of [[1, a], [2, b], [3, c]] as const) db.prepare('UPDATE kept_conversations SET first_at = ?, last_at = ? WHERE source = ?').run(at(n), at(n), f);
  const say = (role: string, text: string) => db.prepare('INSERT INTO dispatch (role, text, at, pending) VALUES (?, ?, ?, 0)').run(role, text, at(5));
  say('you', '主会话的话'); say('lazywhale', `答 ${token}`);
  const table = () => JSON.stringify(db.prepare('SELECT * FROM kept_conversations ORDER BY n').all()), was = table();

  x.loadExtensions({ log: () => undefined }); x.startExtensions();
  await until('the plugin runs', async () => x.extensionStatus().find((s) => s.id === 'lazywhale.history')?.state === 'running');
  assert.deepEqual((await cmd('state')).body, { job: null, last: null, failure: null, check: null });

  // 1.
  await cmd('check', { ids: ['M-1', '2027-01-05'], key: 'k1' });
  const checked = await until('checked', async () => { const s = (await cmd('state')).body.check!; return s.done === s.total && s; });
  assert.deepEqual([checked.key, checked.total], ['k1', 2]);
  assert.ok(checked.found >= 3, `the token is in three places: ${checked.found}`);
  assert.deepEqual(readdirSync(downloads), []);
  step('1. what looks like a password is counted first');

  // 2.
  await cmd('start', { ids: ['M-1', 'M-4', '2027-01-05'] });
  const one = await finished();
  assert.deepEqual([one.conversations, one.missing, one.failed, one.own, one.gone], [3, 0, [], false, false]);
  assert.match(one.name, /^LazyWhale-\d{4}-\d\d-\d\d\.zip$/);
  assert.equal(statSync(join(downloads, one.name)).mode & 0o777, 0o600);
  // Every name that is not plain ASCII is marked as UTF-8, or other systems garble it.
  const zip = readFileSync(join(downloads, one.name)); let marked = 0;
  for (let i = zip.indexOf('PK\x01\x02', 0, 'latin1'); i >= 0; i = zip.indexOf('PK\x01\x02', i + 4, 'latin1')) {
    if (zip.subarray(i + 46, i + 46 + zip.readUInt16LE(i + 28)).some((b) => b > 127)) { assert.ok(zip.readUInt16LE(i + 8) & 0x800); marked++; }
  }
  assert.ok(marked > 0);
  const top = open(one.name), list = JSON.parse(readFileSync(join(top, 'conversations.json'), 'utf8')) as { secrets_hidden: boolean; conversations: { id: string; title: string; folder: string; messages: number }[] };
  assert.deepEqual(readdirSync(top).sort(), ['AGENTS.md', 'CLAUDE.md', 'README.md', 'conversations', 'conversations.json']);
  assert.deepEqual(list.conversations.map((t) => t.id), ['2027-01-05', '4', '1']);
  const t1 = list.conversations.at(-1)!, d1 = join(top, t1.folder);
  assert.equal(t1.title, '修复 a/b: "登录"?');
  assert.ok(existsSync(d1), `the folder has the name the list says: ${readdirSync(join(top, 'conversations')).join(', ')}`);
  assert.doesNotMatch(t1.folder.slice('conversations/'.length), /[/\\:*?"<>|]/);
  interface Block { type: string; text?: string; file?: string; name?: string; output?: string; input?: string; failed?: boolean; images?: { file: string }[] }
  const j1 = JSON.parse(readFileSync(join(d1, 'conversation.json'), 'utf8')) as { format: string; id: string; messages: { role: string; part: number; content: Block[] }[] };
  assert.deepEqual([j1.format, j1.id, j1.messages.length], ['lazywhale-conversation/1', '1', t1.messages]);
  assert.deepEqual(j1.messages.map((m) => [m.role, m.part, ...m.content.map((b) => b.text ?? b.type)]), [
    ['user', 1, '看这两个', 'image', 'file'], ['assistant', 1, '好的。'], ['assistant', 1, 'tool'], ['assistant', 1, 'tool'], ['assistant', 1, 'first end'], ['user', 2, 'after clear'], ['assistant', 2, 'done']]);
  const named = j1.messages.flatMap((m) => m.content).flatMap((b) => [b.file, ...(b.images ?? []).map((i) => i.file)]).filter((f) => !!f) as string[];
  assert.equal(named.length, 3);
  for (const f of named) assert.ok(statSync(join(d1, f)).size > 0, f);
  assert.equal(readFileSync(join(d1, named[1]!), 'utf8'), 'a,b\n');
  assert.equal(readFileSync(join(d1, named[2]!)).toString('base64'), PNG);
  assert.equal(j1.messages[3]!.content[0]!.failed, true);
  const m1 = readFileSync(join(d1, 'conversation.md'), 'utf8');
  for (const s of ['# 修复 a/b: "登录"?', '以下是新的一段对话', '<summary>Bash: Ask &lt;x&gt;</summary>', '````\n', '（失败）']) assert.ok(m1.includes(s), s);
  for (const [, f] of m1.matchAll(/\]\((files\/[^)]+)\)/g)) assert.ok(existsSync(join(d1, decodeURIComponent(f!))), `the page's link works: ${f}`);
  assert.ok(readFileSync(join(top, list.conversations[1]!.folder, 'conversation.md'), 'utf8').includes('two'), 'another agent\'s');
  assert.ok(readFileSync(join(top, list.conversations[0]!.folder, 'conversation.md'), 'utf8').includes('主会话的话'));
  step('2. a zip with a folder for each conversation, all of it in order');

  // 3.
  const all = (d: string) => files(d).map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.ok(!all(top).includes(token) && all(top).includes('[已遮盖]'));
  assert.ok(!all(top).includes('SECRET THOUGHT') && !all(top).includes(tmp), 'no thinking, and no path of this computer to an upload');
  await cmd('start', { ids: ['M-1'], original: true });
  const two = await finished();
  assert.equal(two.name, one.name.replace('.zip', ' (2).zip'), 'the one before stays');
  const with2 = open(two.name), orig = files(with2).filter((f) => f.includes('/original/'));
  assert.ok(orig.length >= 2 && !all(with2).includes(token));
  await cmd('start', { ids: ['M-1'], mask: false });
  const bare = open((await finished()).name);
  assert.ok(all(bare).includes(token) && readFileSync(join(bare, 'README.md'), 'utf8').includes('没有遮盖'));
  step('3. no password in it while the check is on');

  // 4.
  await cmd('start', { ids: ['M-3'] });
  const big = open((await finished()).name), d3 = join(big, 'conversations', readdirSync(join(big, 'conversations'))[0]!);
  const j3 = JSON.parse(readFileSync(join(d3, 'conversation.json'), 'utf8')) as typeof j1;
  assert.equal(j3.messages.length, many + 1);
  assert.equal(j3.messages[0]!.content[0]!.output, long);
  j3.messages.slice(1).forEach((m, i) => assert.ok(m.content[0]!.text!.startsWith(`line ${i} `), `line ${i}`));
  const m3 = readFileSync(join(d3, 'conversation.md'), 'utf8');
  assert.ok(!m3.includes(long) && m3.includes('全文见 conversation.json') && m3.includes(`line ${many - 1} `));
  step('4. a long one comes through whole');

  // 5.
  const before = readdirSync(downloads).length, own = join(config.dataDir, 'plugins', 'lazywhale.history');
  assert.equal((await cmd('start', { ids: ['M-3'] })).status, 200);
  assert.equal((await cmd('start', { ids: ['M-1'] })).status, 409);
  await cmd('cancel');
  const s = await until('stopped', async () => { const v = (await cmd('state')).body; return !v.job && v; });
  assert.deepEqual([s.last, s.failure, readdirSync(downloads).length], [null, null, before]);
  assert.deepEqual(readdirSync(own).filter((f) => f.startsWith('work-')), []);
  assert.equal((await cmd('start', { ids: ['M-99'] })).status, 404);
  assert.equal((await cmd('start', {})).status, 400);
  assert.equal((await cmd('reveal')).status, 404, 'nothing to show');
  chmodSync(downloads, 0o500);
  await cmd('start', { ids: ['M-4'] });
  const kept = await finished();
  chmodSync(downloads, 0o700);
  assert.equal(kept.own, true);
  assert.ok(existsSync(join(own, 'exports', kept.name)));
  assert.equal(table(), was, 'nothing kept was changed');
  step('5. cancelled, refused, and no Downloads folder');
} finally {
  await x.stopExtensions();
  await app.close();
  chmodSync(downloads, 0o700);
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
