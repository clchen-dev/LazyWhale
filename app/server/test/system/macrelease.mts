/*
 * How a version of the Mac app is made on GitHub (.github/workflows/release*.yml, scripts/release/), with stand-ins for
 * Apple's and GitHub's tools; nothing is sent:
 * 1. A file is sent to Apple once; a changed file is new. Without all four files nothing counts as sent.
 * 2. Apple is asked with a valid pass, until it answered or the time is up; its log is shown on a yes and on a no, and only
 *    a yes for every file lets the run go on.
 * 3. A run that waits for Apple goes on only once there is an answer, and only when that very attempt ended by waiting.
 * 4. A version is published once: a half-made draft of the same build is cleared, another build's version left alone.
 * 5. A dry run on another branch never reaches the publishing job, and its own job may not write to the repository.
 * 6. The parts fit together: what a workflow names exists, actions are pinned, and every job that reads a key names the environment.
 *
 *   npx tsx app/server/test/system/macrelease.mts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..'), scripts = join(root, 'scripts/release');
const T = mkdtempSync(join(tmpdir(), 'lw-macrelease-')), bin = join(T, 'bin'), log = join(T, 'log');
mkdirSync(bin);
const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
const start = (cmd: string, args: string[], env: Record<string, string> = {}) => {
  writeFileSync(log, '');
  const r = spawnSync(cmd, args, { cwd: T, encoding: 'utf8', env: { HOME: T, TMPDIR: T, PATH: `${bin}:${process.env.PATH}`, LOG: log, ...env } });
  return { code: r.status, out: r.stdout + r.stderr, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
};
const script = (name: string, args: string[], env: Record<string, string>) => start(join(scripts, name), args, env);
const count = (calls: string[], what: string) => calls.filter((c) => c.startsWith(what)).length;

// 1. Sending, and the tickets.
tool('xcrun', `echo "$1 $2 \${3:-}" >> "$LOG"
[[ "$1 $2" != "notarytool submit" ]] || { [[ "$(cat "$5")" == "the key" ]] && echo "{\\"id\\":\\"id-$(basename "$3")\\"}"; }`);
tool('spctl', 'echo "spctl" >> "$LOG"');
const d = join(T, 'out'); mkdirSync(d);
for (const p of ['arm64', 'x64']) { writeFileSync(join(d, `LazyWhale-1-${p}.dmg`), p); writeFileSync(join(d, `engine-1-${p}.zip`), `z${p}`); }
const notarize = (what: string, dir = d) => script('notarize.sh', [what, dir], { APPLE_API_KEY: 'the key', APPLE_API_KEY_ID: 'i', APPLE_API_ISSUER: 's', GITHUB_SHA: 'c0ffee' });
let r = notarize('send');
assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'notarytool submit'), 4); assert.equal(count(r.calls, 'stapler'), 0);
assert.match(readFileSync(join(d, 'LazyWhale-1-arm64.dmg.submission'), 'utf8'), /^id-LazyWhale-1-arm64\.dmg [0-9a-f]{64} c0ffee$/m);
r = notarize('send'); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'notarytool submit'), 0, 'nothing is sent twice');
writeFileSync(join(d, 'LazyWhale-1-x64.dmg'), 'another build');
r = notarize('send'); assert.equal(count(r.calls, 'notarytool submit'), 1, 'only the changed file');
assert.ok(!readdirSync(T).some((f) => f.startsWith('lw-notary.')), 'the key is not left behind');
mkdirSync(join(T, 'empty')); assert.equal(notarize('send', join(T, 'empty')).code, 1);
r = notarize('staple'); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'stapler staple'), 2); assert.equal(count(r.calls, 'spctl'), 2);
assert.ok(!readdirSync(d).some((f) => f.endsWith('.zip')));

// 2. Asking. SAY: what Apple says for each file, one answer a round; the last one stays.
const w = join(T, 'waiting'); mkdirSync(w);
const ids = [1, 2].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
ids.forEach((id, n) => writeFileSync(join(w, `file${n}.submission`), `${id} sum commit\n`));
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
writeFileSync(join(T, 'apple.mjs'), `import { appendFileSync } from 'node:fs';
const says = JSON.parse(process.env.SAY), asked = {};
globalThis.fetch = async (url, o) => {
  if (url === 'https://logs/it') return Response.json({ status: 'x', statusSummary: 'the summary', issues: [{ message: 'an issue' }] });
  const [, id, logs] = /^https:\\/\\/appstoreconnect\\.apple\\.com\\/notary\\/v2\\/submissions\\/([0-9a-f-]+)(\\/logs)?$/.exec(url);
  appendFileSync(process.env.LOG, (logs ? 'logs ' : 'status ') + id + ' ' + o.headers.authorization + '\\n');
  if (logs) return Response.json({ data: { attributes: { developerLogUrl: 'https://logs/it' } } });
  const list = says[id], s = list[Math.min(asked[id] = (asked[id] ?? -1) + 1, list.length - 1)];
  return typeof s === 'number' ? new Response('no', { status: s }) : Response.json({ data: { attributes: { status: s } } });
};`);
const ask = (a: (string | number)[], b: (string | number)[], ...more: string[]) => start(process.execPath, ['--import', pathToFileURL(join(T, 'apple.mjs')).href, join(scripts, 'ask-apple.mjs'), w, ...more], {
  SAY: JSON.stringify({ [ids[0]]: a, [ids[1]]: b }), APPLE_API_KEY: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, APPLE_API_KEY_ID: 'KEYID', APPLE_API_ISSUER: 'issuer',
});
r = ask(['Accepted'], ['Accepted']); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'logs'), 2, 'the log also on a yes'); assert.match(r.out, /an issue/);
const [head, body, mark] = r.calls[0].split('Bearer ')[1].split('.'), claims = JSON.parse(Buffer.from(body, 'base64url').toString());
assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'KEYID', typ: 'JWT' });
assert.equal(claims.iss, 'issuer'); assert.equal(claims.aud, 'appstoreconnect-v1'); assert.ok(claims.exp - claims.iat <= 1200, 'Apple takes no longer pass');
assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(mark, 'base64url')));
r = ask(['Accepted'], ['In Progress']); assert.equal(r.code, 75, r.out); assert.equal(count(r.calls, 'status'), 2, 'without minutes it asks once'); assert.match(r.out, /not answered yet for: file1/);
r = ask(['In Progress', 'Accepted'], ['Accepted'], '--minutes', '0.01'); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, `status ${ids[1]}`), 1, 'a file with an answer is not asked about again');
r = ask([500], ['Accepted']); assert.equal(r.code, 75, 'trouble at Apple is no answer');
r = ask(['Accepted'], ['Invalid']); assert.equal(r.code, 65, r.out); assert.match(r.out, /file1: Invalid/); assert.match(r.out, /the summary/);
r = ask([401], ['Accepted']); assert.equal(r.code, 1, r.out); assert.match(r.out, /does not take the key/);

// 3. Going on after Apple.
tool('gh', `echo "$*" >> "$LOG"
case "$1 $2" in
  "run list") echo "$RUN" ;;
  "api "*) case "$*" in *matching-refs*) echo "$TAGS" ;; *name=waiting-$WAITED*) echo 1 ;; *) echo 0 ;; esac ;;
  "release view") [[ -z $HAS ]] && exit 1; echo "$HAS" ;;
esac`);
tool('node', 'case "$1" in */ask-apple.mjs) echo "ask" >> "$LOG"; exit "$APPLE_SAYS" ;; esac; echo "<!-- signed -->"');
const run = (attempt: number, status: string, conclusion: string, days: number) => JSON.stringify({ databaseId: 77, attempt, status, conclusion, createdAt: new Date(Date.now() - days * 86400_000).toISOString().replace(/\.\d+Z$/, 'Z') });
const resume = (RUN: string, says: number) => { const x = script('resume.sh', [], { RUN, WAITED: '2', APPLE_SAYS: String(says), GH_REPO: 'o/r' }); return [x.code, count(x.calls, 'ask'), count(x.calls, 'run rerun 77 --failed')]; };
assert.deepEqual(resume(run(2, 'completed', 'failure', 1), 0), [0, 1, 1], 'a yes goes on');
assert.deepEqual(resume(run(2, 'completed', 'failure', 1), 65), [0, 1, 1], 'a no is shown in the run');
assert.deepEqual(resume(run(2, 'completed', 'failure', 1), 75), [0, 1, 0], 'no answer: nothing is started');
assert.deepEqual(resume(run(2, 'completed', 'failure', 8), 75), [1, 1, 0], 'after a week it says so');
assert.deepEqual(resume(run(2, 'completed', 'failure', 1), 1), [1, 1, 0], 'Apple could not be asked');
assert.deepEqual(resume(run(3, 'completed', 'failure', 1), 0), [0, 0, 0], 'the next attempt failed for another reason: somebody has to look');
for (const [s, c] of [['completed', 'success'], ['in_progress', '']] as const) assert.deepEqual(resume(run(2, s, c, 1), 0), [0, 0, 0]);
assert.deepEqual(resume('', 0), [0, 0, 0]);

// 4. Publishing, and the number of a version.
const publish = (HAS: string) => script('publish.sh', [d], { HAS, VERSION: '20270102.1', GITHUB_SHA: 'aaa', GH_REPO: 'o/r', APPLE: '', UPDATE_SIGNING_KEY: 'x' });
r = publish(''); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'release create v20270102.1 --draft'), 1); assert.equal(count(r.calls, 'release edit v20270102.1 --draft=false --prerelease --latest=false'), 1); assert.equal(count(r.calls, 'release delete'), 0);
r = publish('false aaa'); assert.equal(r.code, 0); assert.equal(count(r.calls, 'release create'), 0, 'out already');
r = publish('true aaa'); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'release delete v20270102.1 --yes'), 1); assert.equal(count(r.calls, 'release create'), 1);
for (const other of ['false bbb', 'true bbb']) { r = publish(other); assert.equal(r.code, 1); assert.equal(count(r.calls, 'release create') + count(r.calls, 'release delete'), 0, 'another build has this version'); }
const number = (GITHUB_REF: string, TAGS = '') => { const x = script('version.sh', [], { GITHUB_REF, TAGS, GH_REPO: 'o/r', RUN: '7', WAITED: '' }); assert.equal(x.code, 0, x.out); return x.out.trim(); };
assert.match(number('refs/heads/first-version'), /^version=\d{8}\.1007$/);
assert.match(number('refs/heads/main'), /^version=\d{8}\.1$/); assert.match(number('refs/heads/main', 'refs/tags/v1.9\nrefs/tags/v1.10'), /^version=\d{8}\.11$/);

// 5. and 6.
type Job = { name?: string; uses?: string; if?: string; needs?: string | string[]; environment?: string; permissions?: Record<string, string>; secrets?: string; steps?: { uses?: string; run?: string }[] };
const dir = join(root, '.github/workflows'), flows = readdirSync(dir), text = (f: string) => readFileSync(join(dir, f), 'utf8');
const flow = (f: string) => parse(text(f)) as { permissions: Record<string, string>; jobs: Record<string, Job> };
const jobs = flow('release.yml').jobs, last = jobs.publish;
assert.deepEqual(last.needs, ['version', 'test', 'build', 'notarize']); assert.match(last.if!, /needs\.notarize\.result == 'success'/);
assert.match(last.if!, /github\.ref == 'refs\/heads\/main' &&/); assert.equal(jobs['dry-run'].if, "github.ref != 'refs/heads/main'");
assert.equal(jobs['dry-run'].permissions, undefined); assert.ok(!/publish\.sh|gh release/.test(JSON.stringify(jobs['dry-run'])));
for (const f of flows) {
  const { permissions, jobs: js } = flow(f);
  assert.equal(permissions.contents, 'read', `${f} may only read unless a job says so`);
  for (const [id, j] of Object.entries(js)) {
    assert.ok(j.name, `${f}: ${id} has a name to read`);
    if (/secrets\./.test(JSON.stringify(j))) assert.equal(j.environment, 'release', `${f}: ${id} reads a key`);
    if (j.uses?.includes('_test')) assert.equal(j.secrets, undefined, "a pull request's own code gets no key");
  }
  for (const [, used] of text(f).matchAll(/^\s*(?:- )?uses: (\S+)/gm)) {
    if (used.startsWith('./')) assert.ok(existsSync(join(root, used, used.endsWith('.yml') ? '' : 'action.yml')), `${f}: ${used}`); else assert.match(used, /@[0-9a-f]{40}$/, `${f}: ${used} is not pinned`);
  }
  for (const [s] of text(f).matchAll(/scripts\/[\w/-]+\.(?:sh|mjs)/g)) assert.ok(existsSync(join(root, s)), `${f}: ${s}`);
}
assert.ok(!/secrets/.test(text('_test.yml')));
rmSync(T, { recursive: true, force: true });
console.log('ok');
