/*
 * The words of a task's chat for its steps, its notices and what it is doing (app/web/src/lib/steps.ts), in English and Chinese.
 *
 *   npx tsx app/web/test/chatsteps.mts
 */
import assert from 'node:assert/strict';
import type { SessionMessage } from '../../shared/src/index.ts';
import { doingInWords, grouped, heldInWords, noticeInWords, stepName, stepsInWords } from '../src/lib/steps.ts';
import { lang } from '../src/lib/lang.ts';

const en = lang() === 'en';
const m = (text: string, kind?: SessionMessage['kind'], what?: string): SessionMessage => ({ sessionId: 's', seq: 0, role: 'tool', text, at: '', ...(kind ? { kind } : {}), ...(what ? { what } : {}) });
const is = (got: string, e: string, zh: string) => assert.equal(got, en ? e : zh);

is(stepsInWords([m('Read /a/b.ts', 'read'), m('ls', 'run'), m('Read /a/b.ts', 'read'), m('Read /a/c.ts', 'read'), m('pwd', 'run')]), 'Read 2 files, ran 2 commands', '读取了 2 个文件，运行了 2 条命令');
is(stepsInWords([m('ls', 'run')]), 'Ran 1 command', '运行了 1 条命令');
is(stepsInWords([m('mcp__x__y {}', 'other'), m('Edit /a', 'edit')]), 'Edited 1 file, used a tool 1 time', '修改了 1 个文件，使用了 1 次工具');
is(stepsInWords([m('npm test'), m('lazywhale.get_task')]), 'Ran 1 command, used a tool 1 time', '运行了 1 条命令，使用了 1 次工具'); // Codex: no kind
assert.equal(stepName(m('ls -la', 'run', 'List the files')), 'List the files');
assert.equal(stepName(m('ls -la', 'run')), '', 'only the command itself');
is(stepName(m('Read /a/long path/b.ts', 'read')), 'Read b.ts', '读取 b.ts');

const held = "PreToolUse:Bash hook error: LazyWhale action gate: held as A-21 (Commit (the secret check could not read the commit)) for the user's approval. Do not retry this exact call; more words.";
is(noticeInWords(held), 'Waiting for your approval: Commit (the secret check could not read the commit) (A-21)', '等你批准：Commit (the secret check could not read the commit)（A-21）');
is(noticeInWords('LazyWhale action gate: held as A-1'), 'Waiting for your approval: A-1', '等你批准：A-1');
// A held step stands out only while its card waits; once decided or taken back it is one of the steps, with its end.
{
  const ls = m('ls', 'run'), note: SessionMessage = { ...m(held), role: 'note', seq: 1 }, pwd = m('pwd', 'run');
  assert.deepEqual(grouped([ls, note, pwd], new Map([['A-21', 'pending']])), [[ls], note, [pwd]]);
  for (const states of [new Map([['A-21', 'withdrawn' as const]]), new Map([['A-21', 'executed' as const]]), new Map(), undefined]) assert.deepEqual(grouped([ls, note, pwd], states), [[ls, note, pwd]]);
  is(stepsInWords([ls, note, pwd]), 'Ran 2 commands', '运行了 2 条命令');
  is(heldInWords(note, new Map([['A-21', 'withdrawn']])), 'Asked for approval: Commit (the secret check could not read the commit) (A-21) · Withdrawn', '申请批准：Commit (the secret check could not read the commit)（A-21） · 已撤回');
  is(heldInWords(note), 'Asked for approval: Commit (the secret check could not read the commit) (A-21)', '申请批准：Commit (the secret check could not read the commit)（A-21）');
  const other: SessionMessage = { ...m('[Request interrupted by user]'), role: 'note' };
  assert.deepEqual(grouped([ls, other], new Map()), [[ls], other], 'another notice stays as it is');
}
is(noticeInWords('PreToolUse:Bash hook error: LazyWhale hard rule: never merge a PR. Do not retry.'), 'Not run: never merge a PR.', '没有执行：never merge a PR.');
is(noticeInWords('LazyWhale 硬性规则：不操作 k8s。别的话。'), 'Not run: 不操作 k8s。', '没有执行：不操作 k8s。');
is(noticeInWords('LazyWhale 硬规则：不碰 k8s。别的话。'), 'Not run: 不碰 k8s。', '没有执行：不碰 k8s。'); // wording before 2027, still in old conversations
is(noticeInWords('[Request interrupted by user for tool use]'), 'You stopped it', '已按你的要求停止');
assert.equal(noticeInWords('LazyWhale: A-3 was approved. Send it now.'), 'LazyWhale: A-3 was approved.');
assert.ok(noticeInWords('x'.repeat(900)).length <= 160);

is(doingInWords('Frolicking… (42m 50s · ↓ 13.0k tokens · thinking with high effort)'), 'Working · 42m 50s', '正在处理 · 42m 50s');
is(doingInWords('Pondering…'), 'Working…', '正在处理…');
is(doingInWords(null), 'Working…', '正在处理…');
assert.equal(doingInWords('npm test'), 'npm test', 'an executor that says what it does is shown as it is');
console.log('chat steps: all checks passed');
