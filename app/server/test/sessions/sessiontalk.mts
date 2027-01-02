/*
 * The conversation of a Claude session as the task page's Chat view gets it (sessions.ts readMessages, followMessages),
 * from a transcript written here:
 * 1. What is shown: what you said (also while it was at work), what it answered, its steps, a gate refusal; not what
 *    Claude Code adds by itself (summaries, reminders, notices, commands).
 * 2. Only the last things said are read, with the steps between them; more on request, with the same numbers.
 * 3. While followed, each new line is sent once, a half-written one when it is complete, with the number a later read gives.
 * 4. Another file: the page is told to ask again. Nobody looking for a minute: not followed any more.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/sessions/sessiontalk.mts   (writes its own LAZYWHALE_CONFIG)
 */
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-talk-'));
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ signals: { notify: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
const { db, now } = await import('../../src/db.ts');
const { subscribe } = await import('../../src/bus.ts');
const s = await import('../../src/sessions.ts');
const step = (t: string) => console.log(`ok  ${t}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const sent: { type: string; id?: string; data?: { seq: number; text: string } }[] = [];
subscribe((e) => { if (e.type.startsWith('session-message')) sent.push(e as never); });
const file = join(tmp, 't.jsonl');
const session = (id: string, transcript: string | null) => db.prepare("INSERT INTO sessions (id, task, cwd, state, title, transcript, created_at, updated_at) VALUES (?, NULL, '/tmp', 'idle', 't', ?, ?, ?)").run(id, transcript, now(), now());
const at = '2027-01-01T00:00:00Z';
const line = (o: object) => `${JSON.stringify({ timestamp: at, ...o })}\n`;
const user = (content: unknown, more = {}) => line({ type: 'user', message: { role: 'user', content }, ...more });
const said = (...content: object[]) => line({ type: 'assistant', message: { role: 'assistant', content } });
const text = (t: string) => ({ type: 'text', text: t });
const tool = (command: string) => ({ type: 'tool_use', name: 'Bash', input: { command, ...(command === 'ls' ? { description: 'List the files' } : {}) } });

try {
  // 1.
  writeFileSync(file, [
    user('修一下 é 这个 bug'),
    user('This session is being continued', { isCompactSummary: true }), user('meta', { isMeta: true }), user('side', { isSidechain: true }),
    user('<task-notification>done</task-notification>'), user('<command-name>/clear</command-name>'),
    said({ type: 'thinking', thinking: 'hm' }, text('Looking.'), tool('ls')),
    user([{ type: 'tool_result', is_error: true, content: 'LazyWhale action gate: held as A-1' }, { type: 'tool_result', is_error: true, content: 'exit 1' }]),
    line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '<pasted_content id="1">also this</pasted_content>', origin: { kind: 'human' } } }),
    line({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'a notice', origin: { kind: 'task-notification' } } }),
    user([text('<system-reminder>x</system-reminder>'), text('go on')]), user([text('[Request interrupted by user]')]),
    'not json\n', said(text('Done.')),
  ].join(''));
  session('s-1', file);
  const all = s.readMessages('s-1');
  assert.deepEqual(all.map((m) => [m.role, m.role === 'tool' ? '' : m.text]), [['user', '修一下 é 这个 bug'], ['assistant', 'Looking.'], ['tool', ''], ['note', 'LazyWhale action gate: held as A-1'],
    ['user', 'also this'], ['user', 'go on'], ['note', '[Request interrupted by user]'], ['assistant', 'Done.']]);
  assert.ok(all.every((m, i) => !i || m.seq > all[i - 1]!.seq));
  assert.deepEqual([all[2]!.text, all[2]!.kind, all[2]!.what], ['ls', 'run', 'List the files'], 'a step says its sort and what it is for');
  step('1. what is shown');

  // Pictures pasted in the terminal: with the message, by where its line is, and read back out of it; a tool's are not.
  {
    const own = join(tmp, 'pictures.jsonl'), png = Buffer.from('89504e470d0a1a0a00', 'hex');
    const picture = (media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data: png.toString('base64') } });
    writeFileSync(own, [user('Hello'), user([text('[Image #1] [Image #2] Look at 这个'), picture(), picture('image/svg+xml'), picture('image/webp')]), user([picture()]),
      user([{ type: 'tool_result', tool_use_id: 'x', content: [picture()] }]), user([text('[Image: source: /tmp/a.png]')], { isMeta: true }),
      line({ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: [text('[Image #3] and this'), picture()] } })].join(''));
    session('pics', own);
    const got = s.readMessages('pics');
    assert.deepEqual(got.map((m) => [m.text, m.pictures?.length ?? 0]), [['Hello', 0], ['[Image #1] [Image #2] Look at 这个', 2], ['', 1], ['[Image #3] and this', 1]]);
    const read = (url: string) => { const m = /^api\/sessions\/pics\/pictures\/(\d+)\/(\d+)$/.exec(url)!; return s.pastedPicture('pics', Number(m[1]), Number(m[2])); };
    const all = got.flatMap((m) => m.pictures ?? []).map(read);
    assert.deepEqual(all.map((p) => p?.type), ['image/png', 'image/webp', 'image/png', 'image/png']);
    assert.ok(all.every((p) => p!.data.equals(png)));
    for (const [id, a, n] of [['pics', 3, 0], ['pics', 0, 0], ['pics', 1e9, 0], ['pics', -1, 0], ['pics', NaN, 0], ['nobody', 0, 0]] as const) assert.equal(s.pastedPicture(id, a, n), null);
    step('pictures pasted in the terminal come with their message');
  }

  // 2. 3 MB of steps in between: more than the first look reads.
  appendFileSync(file, Array.from({ length: 3000 }, (_, i) => said(tool(`echo ${i} ${'x'.repeat(1000)}`))).join('') + said(text('Last.')));
  assert.deepEqual(s.readMessages('s-1', 1).map((m) => m.text), ['Last.']);
  const two = s.readMessages('s-1', 2);
  assert.deepEqual([two.length, two[0]!.text, two.at(-1)!.text], [3002, 'Done.', 'Last.']);
  assert.deepEqual(s.readMessages('s-1', 1000).slice(-3002), two, 'the same numbers however much is read');
  step('2. from the end');

  // 3.
  const half = said(text('半句 half'));
  const bytes = Buffer.from(half);
  appendFileSync(file, bytes.subarray(0, bytes.length - 20));
  s.followMessages('s-1');
  assert.equal(s.readMessages('s-1', 1)[0]!.text, 'Last.');
  assert.equal(sent.length, 0);
  appendFileSync(file, bytes.subarray(bytes.length - 20));
  appendFileSync(file, user('next'));
  await wait(400);
  appendFileSync(file, said(text('Answer.')));
  await wait(2300);
  assert.deepEqual(sent.map((e) => e.data!.text), ['半句 half', 'next', 'Answer.']);
  assert.deepEqual(sent.map((e) => e.data!.seq), s.readMessages('s-1', 3).map((m) => m.seq));
  step('3. as it is written');

  // 4.
  sent.length = 0;
  const other = join(tmp, 'u.jsonl');
  writeFileSync(other, user('fresh'));
  db.prepare('UPDATE sessions SET transcript = ? WHERE id = ?').run(other, 's-1');
  session('s-2', null);
  s.followMessages('s-2');
  await wait(100);
  db.prepare('UPDATE sessions SET transcript = ? WHERE id = ?').run(other, 's-2');
  await wait(2300);
  assert.deepEqual(sent.map((e) => [e.type, e.id]).sort(), [['session-messages', 's-1'], ['session-messages', 's-2']]);
  assert.deepEqual(s.followedSessions(), ['s-1', 's-2']);
  const real = Date.now;
  Date.now = () => real() + 61_000;
  await wait(2300);
  Date.now = real;
  assert.deepEqual(s.followedSessions(), []);
  step('4. another file, nobody looking');
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log('sessiontalk: all passed');
process.exit(0);
