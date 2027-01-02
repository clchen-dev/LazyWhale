/*
 * The commands a user never lets a session run (core/neverRun.ts, settings.neverRun): running one is refused in every
 * form, naming one in a search or a text is not, and a new install has none.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/gate/neverrun.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, kv } = await import('../../src/db.ts');
const { getSettings, rereadSettings, setSettings } = await import('../../src/settings.ts');
const { neverRuns } = await import('../../src/core/neverRun.ts');
const gate = await import('../../src/gate.ts');

const LIST = ['kubectl', 'terraform apply'];
for (const c of ['kubectl get pods', '/usr/local/bin/kubectl get pods', 'sudo -E kubectl get po', 'cd x && kubectl logs a | grep b', 'ssh dev "kubectl get pods"', "bash -c 'kubectl get pods'",
  'echo "kubectl get pods" | sh', "cat > a.sh <<'EOF'\nkubectl get pods\nEOF\nbash a.sh", 'K=kubectl; $K get pods', '$(echo kubectl) get pods', '"kube"ctl get pods', 'ls | xargs kubectl delete', 'find . -exec kubectl apply -f {} +',
  "python3 -c 'import subprocess; subprocess.run([\"kubectl\", \"get\"])'", 'git -c alias.x="!kubectl get pods" x', 'docker exec a kubectl get po', 'kubectl \\\n get pods', 'terraform apply', 'terraform -chdir=a apply -auto-approve']) assert.ok(neverRuns(c, LIST), `refused: ${c}`);
for (const c of ['grep -rn kubectl docs/', 'cd docs && rg kubectl | head -5', 'git commit -m "Say when kubectl is refused"', 'git -C /x log --grep kubectl', "cat > note.md <<'EOF'\nkubectl get pods\nEOF", 'echo "ask for kubectl" > note.md',
  'terraform plan', 'mykubectls --help', 'npm test']) assert.equal(neverRuns(c, LIST), null, `fine: ${c}`);
assert.equal(neverRuns('kubectl get pods', []), null);
console.log('ok  running is refused in every form, naming is not');

const call = (command: string) => gate.onPreToolUse('s-1', null, 'Bash', { command }, '/tmp');
assert.deepEqual(getSettings().neverRun, [], 'a new install has none');
assert.equal(getSettings().ownRules, '');
assert.notEqual((await call('kubectl get pods')).decision, 'deny');
setSettings({ neverRun: LIST });
const no = await call('kubectl get pods');
assert.equal(no.decision, 'deny'); assert.match(no.reason ?? '', /kubectl/);
assert.notEqual((await call('grep -rn kubectl docs/')).decision, 'deny');
console.log('ok  the gate asks the list');

// An install from before the list: what held for everyone stays, once.
for (const c of ['kubectl get pods', 'aws --region r eks update-kubeconfig --name p', 'gcloud container clusters get-credentials c1']) assert.equal((await call(c)).decision, 'deny', c);
setSettings({ ownRules: '', neverRun: [] }); rereadSettings();
assert.deepEqual([getSettings().ownRules, getSettings().neverRun], ['', []], 'taken out by the user: they stay out');
console.log('ok  an older install keeps its rules');
process.exit(0);
