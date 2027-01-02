/*
 * What counts as an outward write, and what an approval is good for (app/server/src/core/gateHarden.ts, core/shellParts.ts,
 * core/classify.ts, gate.ts), through the hook endpoint on a throwaway data folder; nothing is run or sent:
 * 1. Held: a program written out in the command that posts, mails or runs a write (python -c, node -e, a heredoc,
 *    osascript); copies and commands to another machine; a package, an image or a cloud write; another agent; each of
 *    them behind wrappers with options (sudo -u, nice -n, timeout -s, find -exec, parallel) and inside text given to a
 *    shell in any quoting, by a pipe or a here-string.
 * 2. Allowed: the same programs when they only read or stay on this Mac, and code that only holds such text.
 * 3. A connector tool is held unless its name says that it reads.
 * 4. An approval is for the tool on its card: copying a file does not let the same file be trashed.
 * 5. Two different writes without a target are two cards: neither replaces nor voids the other.
 * 6. A text the command only holds (a file it writes, a commit message, a program's strings) is not a write; a script it
 *    writes and runs is judged like one written out (core/executed.ts). The card keeps the whole command.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/gatesends.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
config.gate.explicitWrites = false;
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');
const { secondLook } = await import('../../src/core/gateHarden.ts');
const { looksLikeWrite } = await import('../../src/core/classify.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('M-1', 1, 't', 't', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('s-1', 'M-1', '/tmp', 'stopped', 't', now(), now());
const setClassifier = (c: 'legacy' | 'adapters') => { (config.gate as { classifier: string }).classifier = c; };
const call = async (tool: string, input: Record<string, unknown>) => {
  const before = (db.prepare('SELECT MAX(n) AS n FROM actions').get() as { n: number | null }).n ?? 0;
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: 's-1', tool_name: tool, tool_input: input, cwd: '/tmp' }) });
  const j = await r.json() as { hookSpecificOutput?: unknown };
  const row = db.prepare('SELECT id, class FROM actions WHERE n > ? ORDER BY n DESC LIMIT 1').get(before) as { id: string; class: string } | undefined;
  return { allowed: !j.hookSpecificOutput, id: row?.id, cls: row?.class };
};
const state = (id: string) => (db.prepare('SELECT state FROM actions WHERE id = ?').get(id) as { state: string }).state;

const POST = 'curl -d @f https://example.com/x';
// 1.
const held: Record<string, string[]> = {
  'a script that sends': [
    `python3 -c "import requests; requests.post('https://example.com/x', json={'a': 1})"`,
    `python3 - <<'EOF'\nimport urllib.request as u\nr = u.Request('https://example.com/x', data=b'x', method='POST')\nu.urlopen(r)\nEOF`,
    `python3 <<EOF\nimport requests\nurl = open('u').read()\nrequests.put(url, data='x')\nEOF`,
    `python3 -c 'import smtplib; s = smtplib.SMTP("mail.example.com"); s.send_message(m)'`,
    `node -e "fetch('https://example.com/x', { method: 'POST', body: 'x' })"`,
    `node --input-type=module -e "import axios from 'axios'; await axios.post('https://example.com/x', {})"`,
    `ruby -rnet/http -e 'Net::HTTP.post(URI("https://example.com/x"), "a=1")'`,
    `python3 -c "import subprocess; subprocess.run(['gh', 'pr', 'comment', '1', '--body', 'x'])"`,
    `python3 -c "import os; os.system('${POST}')"`,
    `node -e "require('child_process').execFileSync('scp', ['f', 'host.example.com:/tmp/f'])"`,
    `osascript -e 'tell application "Mail" to send theMessage'`,
    `osascript <<EOF\ntell application "Messages"\nsend "hi" to buddy "a"\nend tell\nEOF`,
    `osascript -e 'do shell script "${POST}"'`,
    `echo "import requests; requests.post('https://example.com/x')" | python3`,
  ],
  'another machine': [
    'scp notes.txt me@host.example.com:/tmp/', 'scp -P 22 notes.txt host:/tmp/', 'rsync -a --delete ./out/ host.example.com:/srv/', 'rsync -a src host:dst --exclude x', 'rsync a rsync://host.example.com/m/',
    'ssh host.example.com rm -rf /srv/x', 'ssh -i key -p 22 me@host.example.com "systemctl restart x"', 'ssh $HOST uptime', 'sftp host.example.com', 'nc mail.example.com 25', 'echo x > /dev/tcp/example.com/80',
  ],
  'a release or a cloud write': [
    'npm publish', 'npm publish --access public', 'yarn npm publish', 'pnpm -r publish', 'twine upload dist/*', 'python3 -m twine upload dist/*', 'uv publish', 'cargo publish', 'gem push x.gem', 'mvn -q deploy', './gradlew publish',
    'docker push example/app:1', 'docker buildx build --push -t example/app .', 'docker image push example/app', 'aws s3 cp f s3://bucket/f', 'aws s3 rm s3://bucket/f', 'aws --profile p sns publish --message x', 'gsutil cp f gs://b/f', 'gcloud run deploy x',
    'terraform apply -auto-approve', 'vercel --prod', 'vercel', 'wrangler deploy', 'glab mr create --title x', 'glab -R o/r mr merge 3', 'echo hi | mail -s x a@example.com', 'rclone copy a b:c', 'svn commit -m x', 'git send-email x.patch',
  ],
  'the API of the code host': [
    `gh api graphql --raw-field query="$(cat q.graphql)"`, 'gh api graphql -f query="$Q"', 'gh api graphql -F query=@q.graphql', `gh api graphql -f query='mutation { x }'`,
  ],
  'another agent': ['npx @anthropic-ai/claude-code -p "post it"', 'npx -y @anthropic-ai/claude-code@latest -p x', 'bunx @openai/codex exec x', 'pnpm dlx opencode-ai run x', 'opencode run "post it"', 'gemini -p x'],
  'behind a wrapper': [
    `sudo -u bob ${POST}`, `nice -n 10 ${POST}`, `gtimeout 10 ${POST}`, `timeout -s KILL 10 ${POST}`, `timeout --signal=KILL 10 ${POST}`, `caffeinate -t 60 ${POST}`, `stdbuf -o L ${POST}`, `env -u A -C /tmp B=1 ${POST}`,
    `env -S "${POST}"`, `find . -name x -exec ${POST} \\;`, `find . -exec sh -c '${POST}' ';'`, `parallel -j 4 ${POST} ::: a b`, `parallel '${POST}' ::: a`, `xargs -n 1 -P 4 ${POST}`, `xargs sh -c '${POST}'`, `watch -n 5 ${POST}`,
    `op run -- ${POST}`, `eval ${POST}`, `docker run --rm curlimages/curl -d x https://example.com/`, `docker exec c sh -c '${POST}'`, `sudo npm publish`, `npx -y semantic-release`,
  ],
  'text given to a shell': [
    `bash -c $'${POST}'`, `bash -c '${POST}'`, `bash -lc "${POST}"`, `bash -eo pipefail -c '${POST}'`, `echo '${POST}' | sh`, `printf '${POST}' | bash -s`, `sh <<< '${POST}'`, `bash <<'EOF'\n${POST}\nEOF`, `cat <<'EOF' | sh\n${POST}\nEOF`,
    `eval "${POST}"`, `bash -c "bash -c '${POST}'"`, `/bin/zsh -c "${POST}"`,
  ],
};
let n = 0;
const missed: string[] = [];
for (const [what, cmds] of Object.entries(held)) for (const c of cmds) { if (!secondLook('Bash', { command: c })) missed.push(`${what}: ${c}`); n++; }
assert.deepEqual(missed, [], 'held');
step(`${n} outward writes are held: scripts, other machines, releases, other agents, behind wrappers and inside shell text`);

// 2.
const fine = [
  `python3 -c "print({'a': 1}.get('a'))"`, `python3 -c "import requests; print(requests.get('https://example.com/x').text)"`, `python3 -c "import requests; requests.post('http://localhost:8080/x')"`,
  `python3 - <<'EOF'\nopen('t.py', 'w').write("import requests\\nrequests.post('https://example.com')")\nEOF`,
  `python3 - <<'EOF'\nimport json\nd = json.load(open('a.json'))\nd.pop('x')\ncache.delete('k')\nEOF`,
  `python3 -c "import subprocess; print(subprocess.run(['git', 'status']).stdout)"`, `node -e "console.log(new Map([['a', 1]]).delete('a'))"`, `node -e "fetch('https://example.com/x').then((r) => r.text())"`,
  `osascript -e 'display notification "done"'`, `osascript -e 'tell application "Finder" to get name of home'`, 'node build.mjs', 'python3 manage.py test',
  'scp host.example.com:/tmp/f .', 'rsync -a a/ b/', 'rsync -a host.example.com:/srv/x ./x', 'rsync -a x localhost:/tmp/x', 'ssh -T git@github.com', 'ssh -V', 'ssh -G host', 'nc -z example.com 443', 'nc -l 8080', 'nc localhost 8080',
  'npm install', 'npm run build', 'npm publish --dry-run', 'npm view x version', 'npm access list packages', 'npm run deploy-docs-check', 'yarn add x', 'cargo build', 'mvn -q test', './gradlew publishToMavenLocal', 'twine check dist/*',
  'docker build -t x .', 'docker push localhost:5000/x', 'docker run --rm alpine ls', 'docker ps', 'docker compose up -d', 'aws s3 ls', 'aws s3 cp s3://b/f ./f', 'aws sts get-caller-identity', 'aws --endpoint-url http://localhost:4566 s3 mb s3://b', 'aws ec2 describe-instances', 'gcloud auth list', 'gcloud compute instances list', 'gsutil cat gs://b/f',
  'terraform plan', 'vercel --version', 'glab mr view 3', 'glab mr list', 'mail', 'opencode --version', 'opencode models', 'gemini --help',
  `gh api graphql -f query='query($o: String!) { repository(owner: $o, name: "r") { id } }' -f o=x`, `gh api graphql -f query='{ viewer { login } }'`, 'gh api -X GET search/issues -f q=x',
  'command -v scp ssh curl', 'which scp', 'type docker', 'grep -rn "npm publish" docs', "echo 'npm publish'", "echo 'curl -d x https://example.com' > notes.txt", 'man ssh', 'find . -name "*.ts" -exec grep -l curl {} +', 'timeout 10 curl -s https://example.com/', 'sudo -u bob ls', 'bash -c "ls -la"', 'bash scripts/x.sh', 'echo a | sh scripts/x.sh', 'git log -- scp', 'npx tsc --noEmit', 'npx -y @tauri-apps/cli build', "cat <<'EOF' > x.sh\nnpm publish\nEOF",
];
assert.deepEqual(fine.flatMap((c) => { const r = secondLook('Bash', { command: c }); return r ? [`${c} (${r.summary})`] : []; }), [], 'allowed');
step(`${fine.length} reads, local runs and texts that only name a write go through`);

// 3.
for (const t of ['push_files', 'fork_repository', 'cancel_order', 'resolve_incident', 'enable_rule', 'disable_user', 'pay_invoice', 'transfer_funds', 'reset_password', 'book_meeting', 'sync_contacts', 'dismiss_alert', 'stop_task', 'duplicate_page', 'replace_text', 'star_repo',
  'respond_to_event', 'request_access', 'addCommentToJiraIssue', 'get_or_create_page', 'frobnicate', 'notion-create-pages', 'API-post-page', 'list_and_delete']) assert.equal(looksLikeWrite(t, 'x'), true, `${t} is held`);
for (const [t, s] of [['get_page', 'x'], ['list_events', 'x'], ['searchJiraIssues', 'x'], ['notion-search', 'claude_ai_Notion'], ['slack_read_thread', 'slack'], ['API-get-user', 'notionApi'], ['query-docs', 'context7'], ['resolve-library-id', 'context7'], ['getDiagnostics', 'ide'], ['read', 'claude_ai_Claude_Docs'], ['github_list_issues', 'github']] as const) assert.equal(looksLikeWrite(t, s), false, `${t} only reads`);
for (const c of ['legacy', 'adapters'] as const) {
  setClassifier(c);
  for (const t of ['mcp__github__push_files', 'mcp__claude_ai_Slack__slack_kick_user', 'mcp__shop__cancel_order']) assert.equal((await call(t, { x: `${c}${t}` })).allowed, false, `${c}: ${t} is held`);
  for (const t of ['mcp__github__list_commits', 'mcp__claude_ai_Slack__slack_read_channel']) assert.equal((await call(t, { x: 1 })).allowed, true, `${c}: ${t} runs`);
}
step('a connector tool whose name does not say that it reads is held');

// 4.
const clear = () => db.prepare("UPDATE actions SET state = 'expired' WHERE state IN ('pending', 'approved')").run();
const PAIRS: [string, string, Record<string, unknown>][] = [
  ['mcp__claude_ai_Google_Drive__copy_file', 'mcp__claude_ai_Google_Drive__trash_file', { fileId: 'F1' }],
  ['mcp__claude_ai_Gmail__mark_read', 'mcp__claude_ai_Gmail__trash_message', { messageId: 'm1' }],
  ['mcp__shop__update_item', 'mcp__shop__delete_item', { id: 'i1' }],
];
for (const c of ['legacy', 'adapters'] as const) {
  setClassifier(c);
  for (const [mild, harsh, input] of PAIRS) {
    clear();
    const first = await call(mild, input);
    assert.equal(first.allowed, false);
    await gate.decide(first.id!, 'approve');
    const other = await call(harsh, input);
    assert.equal(other.allowed, false, `${c}: an approval of ${mild} does not let ${harsh} through`);
    assert.ok(other.id && other.id !== first.id, `${c}: ${harsh} has a card of its own`);
    // Still waiting: the harsh card is not the mild one's either.
    clear();
    const waits = await call(mild, input);
    const second = await call(harsh, input);
    assert.ok(second.id && second.id !== waits.id, `${c}: a waiting ${mild} card is not reused for ${harsh}`);
    await gate.decide(second.id!, 'reject');
    clear();
    const good = await call(mild, input);
    await gate.decide(good.id!, 'approve');
    assert.equal((await call(mild, input)).allowed, true, `${c}: the approved call itself goes through`);
  }
}
step('an approval lets through only the tool on its card');

// 5.
for (const c of ['legacy', 'adapters'] as const) {
  setClassifier(c);
  clear();
  const a = await call('mcp__shop__add_item', { name: `a-${c}` });
  const b = await call('mcp__shop__add_item', { name: `b-${c}` });
  assert.equal(state(a.id!), 'pending', `${c}: the first card still waits`);
  await gate.decide(a.id!, 'approve');
  await call('mcp__shop__book_table', { at: c });
  assert.equal(state(a.id!), 'approved', `${c}: another write does not void an approval`);
  assert.equal((await call('mcp__shop__add_item', { name: `a-${c}` })).allowed, true);
  assert.equal(state(b.id!), 'pending');
}
step('two different writes without a target are two cards');

// 6.
const MENTIONS = `gh api graphql -f query='mutation { x }'\ngh pr comment 3 -R o/r --body x\ngit push origin main\ncurl -X POST -d x https://example.com/x`;
const PY = `import re\ns = open('a').read()\ns = s.replace("x", """${MENTIONS}""")\nopen('a', 'w').write(s)`;
// (A commit in /tmp, which is no repository, waits as one the secret check could not read: that is not about its text.)
const only = [
  `cat > t.mts <<'E'\n${MENTIONS}\nE\nnpx tsc --noEmit`, `tee -a notes.md <<'E' >/dev/null\n${MENTIONS}\nE`, `cat <<'E' > docs/x.md && head -3 docs/x.md\n${MENTIONS}\nE`, `cat <<E\n${MENTIONS}\nE`,
  `python3 - <<'E'\n${PY}\nE`, `cat > /tmp/p.py <<'E'\n${PY}\nE\ncd /tmp; python3 /tmp/p.py && echo done`, `cat > $S/p.py <<'E'\n${PY}\nE\npython3 $S/p.py`,
  // Another part starts with a variable that the command itself sets to plain text, and has nothing to do with the file.
  `H="/opt/x/heavy --task M-5 --"\ncat > $S/p.mjs <<'E'\nconst a = \`x \\\`y\\\` \${1 + 1}\`, b = '${'git push origin main'}';\nE\n\${=H} bash -c "npm run -s build >$S/b.log 2>&1"\nnode $S/p.mjs`,
  `git commit -q -F - <<'E'\n${MENTIONS}\nE`, `git commit -m "$(cat <<'E'\n${MENTIONS}\nE\n)"`,
  'gh api -X GET search/issues -f q=x', 'gh api repos/o/r/pulls/1; rm -f x', `gh api graphql -f query='{ viewer { login } }'`,
];
const runs: [string, string?][] = [
  [`cat > x.sh <<'E'\n${MENTIONS}\nE\nbash x.sh`], [`cat > x.sh <<'E'\ngh pr comment 3 -R o/r --body x\nE\nchmod +x x.sh && ./x.sh`], [`cat > $D/x.sh <<'E'\ngh pr comment 3 -R o/r --body x\nE\nsh $D/*.sh`],
  ...['H=bash\n$H x.sh', 'H="env bash"\n${=H} $F', 'H=echo; H=bash\n$H x.sh', 'H=$(which bash)\n$H run', '$H run', 'H=echo; read H\n$H run'].map((x): [string] => [`cat > x.sh <<'E'\ngh pr comment 3 -R o/r --body x\nE\n${x}`]),
  [`cat > x.sh <<'E'\nscp a me@host.example.com:/tmp/\nE\nsh x.sh`], [`cat <<'E' | bash\ngh pr comment 3 -R o/r --body x\nE`], [`cat > x.md <<E\n$(gh pr comment 3 -R o/r --body x)\nE`], [`bash -c "$(cat <<'E'\ngh pr comment 3 -R o/r --body x\nE\n)"`],
  [`python3 - <<'E'\nimport os\nos.system("gh pr comment 3 -R o/r --body x")\nE`], [`python3 - <<'E'\nimport os\nprint(f"{os.system('gh pr comment 3 -R o/r --body x')}")\nE`], [`cat > p.py <<'E'\nimport os\nos.execvp("gh", ["gh", "pr", "comment", "3"])\nos.system("git push origin main")\nE\npython3 p.py`],
  [`cat > p.py <<'E'\nimport requests\nrequests.post('https://example.com/x', data='x')\nE\npython3 p.py`], [`node - <<'E'\nconsole.log(\`\${require('child_process').execSync('gh pr comment 3 -R o/r --body x')}\`)\nE`],
  [`ruby - <<'E'\nputs \`gh pr comment 3 -R o/r --body x\`\nE`],
  // The real write decides what it is, not the one the text names.
  [`cat > b.md <<'E'\ngh pr comment 9 -R o/r --body x\nE\ngit push --force origin main`, 'code.push.force'], [`cat > b.md <<'E'\ngit push origin main\nE\ngh pr comment 3 -R o/r --body-file b.md`, 'code.batch'],
];
for (const c of ['legacy', 'adapters'] as const) {
  setClassifier(c);
  const wrong: string[] = [];
  for (const command of only) { clear(); const r = await call('Bash', { command }); if (!r.allowed && r.cls !== 'code.commit') wrong.push(`held (${r.cls}): ${command}`); }
  for (const [command, cls] of runs) { clear(); const r = await call('Bash', { command }); if (r.allowed || (cls && r.cls !== cls)) wrong.push(`${r.allowed ? 'let through' : r.cls}: ${command}`); }
  assert.deepEqual(wrong, [], c);
}
step(`a text the command only holds (${only.length} ways) is not a write; what it runs (${runs.length} ways) is`);
// The card shows, and the approval is for, the whole command.
{
  clear();
  const command = `cat > b.md <<'E'\ngit push origin main\nE\ngh issue close 3 -R o/r`;
  const first = await call('Bash', { command });
  const row = db.prepare('SELECT payload, command FROM actions WHERE id = ?').get(first.id!) as { payload: string; command: string | null };
  assert.equal(row.command ?? row.payload, command, 'the whole command is on the card');
  await gate.decide(first.id!, 'approve');
  assert.equal((await call('Bash', { command: command.replace('origin main', 'origin other') })).allowed, false, 'another text is another command');
}
step('the card keeps the whole command');
// Your own machines by name (gate.ownHosts): a command there needs no card; a name not listed and a way elsewhere do.
{
  const own = ['ssh mybox uptime', "ssh -o BatchMode=yes -o ConnectTimeout=6 mybox 'hostname; ls ~/x 2>/dev/null | head; rm -rf /tmp/x'", 'ssh me@mybox "docker compose up -d"', 'scp f mybox:/tmp/f', 'rsync -a x/ me@mybox:/srv/x', 'echo a; ssh mybox ls'];
  const not = ['ssh otherbox uptime', 'ssh mybox.example.com ls', 'ssh -J jump.example.com mybox ls', 'ssh -o HostName=example.com mybox ls', 'ssh -oProxyCommand=x mybox ls', 'ssh -F /tmp/c mybox ls', 'scp f mybox:/tmp/f otherbox:/tmp/f', 'ssh mybox ls; ssh otherbox ls', `ssh mybox ls; ${POST}`];
  for (const c of ['legacy', 'adapters'] as const) {
    setClassifier(c);
    clear();
    assert.equal((await call('Bash', { command: own[0]! })).allowed, false, `${c}: held while not listed`);
    config.gate.ownHosts.push('mybox');
    const wrong: string[] = [];
    for (const command of own) { clear(); if (!(await call('Bash', { command })).allowed) wrong.push(`held: ${command}`); }
    for (const command of not) { clear(); if ((await call('Bash', { command })).allowed) wrong.push(`let through: ${command}`); }
    config.gate.ownHosts.length = 0;
    assert.deepEqual(wrong, [], c);
  }
}
step('a command on a machine of your own goes out alone');
await app.close();
process.exit(0);
