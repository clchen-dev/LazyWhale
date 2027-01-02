/*
 * docs/PRIVACY.md names every service the plugins reach, and nothing is downloaded by a shown command unchecked.
 * 1. Each agent's own service and every address its sandbox may reach belongs to a name on that page.
 * 2. An install command that fetches a program with curl checks its sum; what the page installs has one too.
 *
 *   npx tsx app/server/test/system/privacy.mts
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = [resolve(import.meta.dirname, '../../..'), resolve(import.meta.dirname, '../../../..')].find((d) => existsSync(join(d, 'docs/PRIVACY.md')))!;
const page = readFileSync(join(root, 'docs/PRIVACY.md'), 'utf8');
const WHO: Record<string, string> = { 'chatgpt.com': 'OpenAI', 'openai.com': 'OpenAI', 'claude.ai': 'Anthropic', 'anthropic.com': 'Anthropic', 'grok.com': 'xAI', 'x.ai': 'xAI', 'cursor.com': 'Cursor', 'cursor.sh': 'Cursor', 'opencode.ai': 'OpenCode (its own models', 'github.com': 'GitHub', 'npmjs.org': 'npm' };
const named = (host: string, by: string) => { const d = Object.keys(WHO).find((k) => host === k || host.endsWith(`.${k}`)); assert.ok(d, `${by}: say on docs/PRIVACY.md who ${host} is, then add it here`); assert.ok(page.includes(WHO[d]!), `${by}: docs/PRIVACY.md does not name ${WHO[d]}`); };

interface Package { url: string; integrity?: string }
interface Install { command?: string; arm64?: Package; x64?: Package }
let agents = 0;
for (const p of readdirSync(join(root, 'plugins'))) {
  const f = join(root, 'plugins', p, 'package.json');
  if (!existsSync(f)) continue;
  const c = (JSON.parse(readFileSync(f, 'utf8')) as { lazywhale?: { contributes?: { executors?: { id: string; service?: string; box?: { hosts?: string[] } | boolean; install?: Install }[] } } }).lazywhale?.contributes;
  for (const e of c?.executors ?? []) {
    agents++;
    if (e.service) named(new URL(e.service).hostname, e.id);
    for (const h of (typeof e.box === 'object' ? e.box.hosts : undefined) ?? []) named(h.replace(/^\*?\./, ''), e.id);
    for (const a of [e.install?.arm64, e.install?.x64]) if (a) { named(new URL(a.url).hostname, e.id); assert.match(a.integrity ?? '', /^sha(256|512)-/, e.id); }
    if (/\bcurl\b/.test(e.install?.command ?? '')) {
      assert.match(e.install!.command!, /shasum -a 256 -c/, `${e.id}: its command checks what it fetched`);
      for (const a of [e.install?.arm64, e.install?.x64]) if (a) assert.ok(e.install!.command!.includes(Buffer.from(a.integrity!.slice(7), 'base64').toString('hex')), `${e.id}: with the same sum`);
    }
  }
}
assert.ok(agents >= 3);
// Nothing that runs here is "whatever is newest": a version and its sum are in the script.
for (const f of readdirSync(join(root, 'scripts'), { recursive: true, encoding: 'utf8' })) if (/\.(sh|mjs)$/.test(f)) assert.ok(!/releases\/latest\/download/.test(readFileSync(join(root, 'scripts', f), 'utf8')), `scripts/${f} downloads an unpinned version`);
console.log('ok privacy');
process.exit(0);
