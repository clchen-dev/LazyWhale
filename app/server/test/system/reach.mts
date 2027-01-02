/*
 * Is the network up (app/server/src/core/reach.ts): the internet first, then the AI services, so the page says whose
 * trouble it is. curl, route and networksetup are stand-ins, each answering what a file beside it says; nothing leaves this Mac.
 * 1. All well: what the Mac is connected to, a row for Claude, and one for each model API, not for one on this Mac.
 * 2. No internet: that alone is trouble; the services wait for it. Not connected at all is said as such.
 * 3. A network that wants a sign-in first answers Apple's page itself: said as such.
 * 4. The internet works and one service does not answer, or answers with an error of its own: only that one is red.
 * 5. A network that keeps only Apple's page out is a working one.
 * 6. One lost answer is asked again and is no trouble.
 * 7. Watch-only mode lets these looks through, and no curl that sends something.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<{}> npx tsx app/server/test/system/reach.mts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { config } = await import('../../src/config.ts');
assert.ok(process.env.LAZYWHALE_DATA && !config.dataDir.endsWith('/state/lazywhale'), 'a throwaway data folder');
const B = mkdtempSync(join(tmpdir(), 'reach-'));
// curl's stand-in: the last argument is the address; a file named after its host holds "<code> <body>"; none: no answer.
writeFileSync(join(B, 'curl'), `#!/bin/bash
u="\${@: -1}"; h=\${u#*://}; h=\${h%%/*}; echo "$*" >> ${B}/asked
[ -f ${B}/once.$h ] && { rm ${B}/once.$h; exit 28; }
[ -f ${B}/$h ] || exit 6
read -r c b < ${B}/$h; printf '%s\\n%s 0.0420' "$b" "$c"
`, { mode: 0o755 });
writeFileSync(join(B, 'route'), `#!/bin/bash\ncat ${B}/dev 2>/dev/null\n`, { mode: 0o755 });
writeFileSync(join(B, 'networksetup'), "#!/bin/bash\nprintf 'Hardware Port: Wi-Fi\\nDevice: en0\\nEthernet Address: 00\\n'\n", { mode: 0o755 });
const { kv } = await import('../../src/db.ts');
(config as { claude: string }).claude = join(B, 'curl');
const { reach, servicesInUse, setReachBin } = await import('../../src/core/reach.ts');
setReachBin(B);
const step = (s: string) => console.log(`ok  ${s}`);
const says = (host: string, text: string | null) => (text === null ? rmSync(join(B, host), { force: true }) : writeFileSync(join(B, host), `${text}\n`));
const APPLE = 'captive.apple.com', CLAUDE = 'api.anthropic.com', DEEP = 'api.deepseek.com';
const look = async () => (await reach()).map((r) => [r.short ?? r.name, r.of, r.health.state, r.health.text]);

const api = (id: string, name: string, base: string) => ({ id, name, provider: 'custom', site: null, format: 'chat', base, model: 'm', hasKey: false, tools: true, error: null, detail: null, checkedAt: null });
kv.set('models.apis', [api('1', 'DeepSeek', `https://${DEEP}/v1`), api('2', 'DeepSeek again', `https://${DEEP}/beta`), api('3', 'Ollama', 'http://localhost:11434/v1'), api('4', 'At home', 'http://192.168.1.9:8000/v1')]);
assert.deepEqual(servicesInUse().map((s) => s.name), ['Claude', 'DeepSeek']);
says(APPLE, '200 <BODY>Success</BODY>'); says(CLAUDE, '404'); says(DEEP, '401'); says('dev', '  interface: en0');
assert.deepEqual(await look(), [['Internet', 'network', 'ok', 'Wi-Fi · 42 ms'], ['Claude', 'ai', 'ok', `${CLAUDE} · 42 ms`], ['DeepSeek', 'ai', 'ok', `${DEEP} · 42 ms`]]);
step('1. all well: what it is connected to, and each service once');

for (const h of [APPLE, CLAUDE, DEEP]) says(h, null);
let r = await look();
assert.deepEqual(r.map((x) => x[2]), ['bad', 'unknown', 'unknown']);
assert.match(r[0]![3]!, /^Connected to Wi-Fi, but there is no internet/);
says('dev', null);
assert.match((await look())[0]![3]!, /not connected to a network/);
says('dev', '  interface: en0');
step('2. no internet: one red row, the services wait');

says(APPLE, '200 <html>Welcome to the hotel</html>');
r = await look();
assert.deepEqual(r.map((x) => x[2]), ['bad', 'unknown', 'unknown']);
assert.match(r[0]![3]!, /wants a sign-in first/);
step('3. a network that wants a sign-in');

says(APPLE, '200 <BODY>Success</BODY>'); says(DEEP, '503');
r = await look();
assert.deepEqual(r.map((x) => x[2]), ['ok', 'bad', 'bad']);
assert.match(r[1]![3]!, /The internet works, but api\.anthropic\.com does not answer/);
assert.match(r[2]![3]!, /error \(503\).*on their side/);
step('4. the internet works, a service does not');

says(APPLE, null); says(CLAUDE, '404');
assert.deepEqual((await look())[0]!.slice(2), ['ok', 'Wi-Fi']);
step('5. only Apple\'s page kept out');

says(APPLE, '200 <BODY>Success</BODY>'); says(`once.${CLAUDE}`, 'x');
assert.equal((await look())[1]![2], 'ok');
step('6. one lost answer is asked again');

const { observeRefusal } = await import('../../src/core/observe.ts');
const { readFileSync } = await import('node:fs');
assert.equal(observeRefusal('curl', ['-q', '-s', '-I', '-m', '5', '-w', '\n%{http_code}', 'https://x.test/'], true), null);
for (const bad of [['-d', 'a=1', 'https://x.test/'], ['-X', 'POST', 'https://x.test/'], ['-o', '/tmp/x', 'https://x.test/'], ['-T', 'f', 'https://x.test/'], ['-sd', 'a', 'https://x.test/'], ['--data=a', 'https://x.test/']]) assert.ok(observeRefusal('curl', bad, true), bad.join(' '));
assert.ok(observeRefusal('route', ['delete', 'default'], true) && observeRefusal('networksetup', ['-setairportpower', 'en0', 'off'], true));
assert.doesNotMatch(readFileSync(join(B, 'asked'), 'utf8'), / -(d|X|T|H|u) /);
step('7. watch-only: plain looks only');
rmSync(B, { recursive: true, force: true });
