/**
 * What every client can use stays usable by every client: the shared types and words, and the plugins' contracts, import
 * only each other and the language package, and touch nothing that only Node or only a browser has.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const under = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'test' || e.name === 'node_modules' ? [] : e.isDirectory() ? under(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []));
const contracts = readdirSync(join(app, 'packages')).filter((n) => n.endsWith('-contract') && existsSync(join(app, 'packages', n, 'package.json')));
const files = [join(app, 'shared'), ...contracts.map((n) => join(app, 'packages', n))].flatMap(under);
assert.ok(files.length > 8 && contracts.length > 1, 'the shared code was found');

const wrong: string[] = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  for (const m of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)) if (!/^(\.{1,2}\/|@lazywhale\/(language|[a-z-]+-contract)$|@ws\/shared$)/.test(m[1]!)) wrong.push(`${relative(app, f)} imports ${m[1]}`);
  for (const m of text.matchAll(/(?<![\w.'"`-])(process|document|window|localStorage|Buffer)\.\w/g)) wrong.push(`${relative(app, f)} uses ${m[1]}`);
}
assert.deepEqual(wrong, []);
console.log(`ok: ${files.length} shared files need neither Node nor a browser`);
