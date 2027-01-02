/*
 * How a Mac release waits for Apple (scripts/mac-notarize.sh, .github/workflows/mac-app.yml and mac-app-again.yml), with
 * stand-ins for Apple's and GitHub's tools; nothing is sent:
 * 1. A file is sent once: run again after a timeout (75), the script asks about the same submission. A changed file is new.
 * 2. Apple's no ends with 1, its log is shown either way, and a ticket is put on only when every file is accepted.
 * 3. The repeat workflow runs the newest run again only when that very attempt ended waiting for Apple.
 * 4. The release step publishes a version once, clears its own half-made draft, and leaves another build's version alone.
 * 5. A run on another branch is a trial: it never reaches the release job, and its own job may not write to the repository.
 *
 *   npx tsx app/server/test/system/macrelease.mts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const T = mkdtempSync(join(tmpdir(), 'lw-macrelease-')), bin = join(T, 'bin'), log = join(T, 'log');
mkdirSync(bin);
const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
const bash = (script: string, env: Record<string, string> = {}, cwd = T) => {
  writeFileSync(log, '');
  const r = spawnSync('bash', ['-eo', 'pipefail', '-c', script], { cwd, encoding: 'utf8', env: { HOME: T, TMPDIR: T, PATH: `${bin}:${process.env.PATH}`, LOG: log, ...env } });
  return { code: r.status, out: r.stdout + r.stderr, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
};

// 1 and 2.
tool('xcrun', `echo "$1 $2 \${3:-}" >> "$LOG"
case "$1 $2" in
  "notarytool submit") echo "{\\"id\\":\\"id-$(basename "$3")\\"}" ;;
  "notarytool wait") [[ $SAY != "In Progress" ]] || { echo '{"status":"In Progress"}'; exit 1; }; echo "{\\"status\\":\\"$SAY\\"}" ;;
  "notarytool log") echo "the log of $3" ;;
esac`);
tool('spctl', 'echo "spctl" >> "$LOG"');
const d = join(T, 'out'); mkdirSync(d);
for (const p of ['arm64', 'x64']) { writeFileSync(join(d, `LazyWhale-1-${p}.dmg`), p); writeFileSync(join(d, `engine-1-${p}.zip`), `z${p}`); }
const apple = { APPLE_API_KEY_FILE: 'k', APPLE_API_KEY_ID: 'i', APPLE_API_ISSUER: 's', GITHUB_SHA: 'c0ffee' };
const ask = (SAY: string) => bash(`${JSON.stringify(join(root, 'scripts/mac-notarize.sh'))} ${JSON.stringify(d)}`, { ...apple, SAY });
const count = (calls: string[], what: string) => calls.filter((c) => c.startsWith(what)).length;
let r = ask('In Progress');
assert.equal(r.code, 75, r.out); assert.equal(count(r.calls, 'notarytool submit'), 4); assert.equal(count(r.calls, 'stapler'), 0);
assert.match(readFileSync(join(d, 'LazyWhale-1-arm64.dmg.submission'), 'utf8'), /^id-LazyWhale-1-arm64\.dmg [0-9a-f]{64} c0ffee$/m);
r = ask('Invalid');
assert.equal(r.code, 1); assert.equal(count(r.calls, 'notarytool submit'), 0, 'nothing is sent twice'); assert.match(r.out, /the log of id-engine-1-x64\.zip/); assert.equal(count(r.calls, 'stapler'), 0);
writeFileSync(join(d, 'LazyWhale-1-x64.dmg'), 'another build');
r = ask('Accepted');
assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'notarytool submit'), 1, 'only the changed file'); assert.equal(count(r.calls, 'stapler staple'), 2); assert.equal(count(r.calls, 'notarytool log'), 4, 'the log also on a yes');
assert.deepEqual(readdirSync(d).sort(), ['LazyWhale-1-arm64.dmg', 'LazyWhale-1-x64.dmg']);

// 3.
const flow = (f: string) => parse(readFileSync(join(root, '.github/workflows', f), 'utf8'));
tool('gh', `echo "$*" >> "$LOG"
case "$1 $2" in
  "run list") echo "$RUN" ;;
  "api "*) case "$2" in *name=waiting-$WAITED) echo 1 ;; *) echo 0 ;; esac ;;
  "release view") [[ -z $HAS ]] && exit 1; echo "$HAS" ;;
esac`);
const again = flow('mac-app-again.yml').jobs.again.steps[0].run as string;
const run = (attempt: number, status: string, conclusion: string, days: number) => JSON.stringify({ databaseId: 77, attempt, status, conclusion, createdAt: new Date(Date.now() - days * 86400_000).toISOString().replace(/\.\d+Z$/, 'Z') });
const reruns = (RUN: string, WAITED: string) => { const x = bash(again, { RUN, WAITED, GH_REPO: 'o/r', HAS: '' }); return { n: count(x.calls, 'run rerun 77 --failed'), ...x }; };
let a = reruns(run(2, 'completed', 'failure', 1), '2'); assert.equal(a.n, 1, a.out); assert.equal(a.code, 0);
a = reruns(run(3, 'completed', 'failure', 1), '2'); assert.equal(a.n, 0, 'the next attempt was refused: somebody has to look'); assert.equal(a.code, 0, a.out);
for (const [s, c] of [['completed', 'success'], ['in_progress', '']] as const) { a = reruns(run(2, s, c, 1), '2'); assert.equal(a.n, 0); assert.equal(a.code, 0, a.out); }
a = reruns(run(2, 'completed', 'failure', 8), '2'); assert.equal(a.n, 0); assert.equal(a.code, 1, 'after a week it says so');
a = reruns('', '2'); assert.equal(a.n, 0); assert.equal(a.code, 0, a.out);

// 4.
const jobs = flow('mac-app.yml').jobs, publish = (jobs.release.steps as { name?: string; run?: string }[]).find((s) => s.name === 'Publish')!.run!;
tool('node', 'echo "<!-- signed -->"');
const go = (HAS: string) => bash(publish, { HAS, RUN: '', WAITED: '', VERSION: '20270102.1', GITHUB_SHA: 'aaa', GH_REPO: 'o/r', APPLE: '', UPDATE_SIGNING_KEY: 'x' });
r = go(''); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'release create v20270102.1 --draft'), 1); assert.equal(count(r.calls, 'release edit v20270102.1 --draft=false --prerelease --latest=false'), 1); assert.equal(count(r.calls, 'release delete'), 0);
r = go('false aaa'); assert.equal(r.code, 0); assert.equal(count(r.calls, 'release create'), 0, 'out already');
r = go('true aaa'); assert.equal(r.code, 0, r.out); assert.equal(count(r.calls, 'release delete v20270102.1 --yes'), 1); assert.equal(count(r.calls, 'release create'), 1);
for (const other of ['false bbb', 'true bbb']) { r = go(other); assert.equal(r.code, 1); assert.equal(count(r.calls, 'release create') + count(r.calls, 'release delete'), 0, 'another build has this version'); }
// A release needs the checks, both builds and, with an account, Apple's yes.
assert.deepEqual(jobs.release.needs, ['plan', 'checks', 'build', 'notarize']); assert.match(jobs.release.if, /needs\.notarize\.result == 'success'/);
assert.ok(existsSync(join(root, 'scripts/mac-verify.sh')));

// 5.
assert.match(jobs.release.if, /github\.ref == 'refs\/heads\/main' &&/); assert.equal(jobs.trial.if, "github.ref != 'refs/heads/main'");
assert.equal(flow('mac-app.yml').permissions.contents, 'read'); assert.equal(jobs.trial.permissions, undefined);
assert.ok(!JSON.stringify(jobs.trial).includes('gh release'));
const plan = (GITHUB_REF: string) => { const o = join(T, 'plan'); writeFileSync(o, ''); const x = bash(jobs.plan.steps[0].run, { GITHUB_REF, GITHUB_OUTPUT: o, GH_REPO: 'o/r', RUN: '7', WAITED: '', HAS: '' }); assert.equal(x.code, 0, x.out); return readFileSync(o, 'utf8').trim(); };
assert.match(plan('refs/heads/first-version'), /^version=\d{8}\.1007$/);
console.log('ok');
