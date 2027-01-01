import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve as path } from 'node:path';
import { buildCatalog, resolve, type CallRow } from './catalog.ts';

/*
 * Checks a working copy of the action catalog before its pull request (run by scripts/catalog-check):
 *   catalog-check <folder with the .yaml files> [--rows <file>]
 * Prints what loads and what is rejected (and why), and, with --rows (a JSON list of recorded calls LazyWhale wrote for a
 * draft task), which action each of those calls is under this copy. Exit 1 when a definition is rejected or the
 * folder cannot be read. It reads files only: LazyWhale itself keeps reading the merged catalog, never this copy.
 */

const args = process.argv.slice(2);
const at = args.indexOf('--rows');
const rowsFile = at >= 0 ? args[at + 1] : null;
const dir = path(args.find((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1)) ?? '.claude/actions');
if (!existsSync(dir)) { console.error(`no such folder: ${dir}`); process.exit(1); }
const files: Record<string, string> = {};
for (const f of readdirSync(dir).filter((x) => /\.ya?ml$/.test(x)).sort()) files[f] = readFileSync(join(dir, f), 'utf8');
const c = buildCatalog(files, 'working-copy', dir);
console.log(`${dir}: ${c.actions.length} action(s), ${c.flows.length} flow(s), ${Object.keys(c.fields).length} Jira field(s) loaded from ${Object.keys(files).length} file(s)`);
if (c.problem) console.log(`problem: ${c.problem}`);
for (const r of c.rejected) console.log(`REJECTED  ${r.file}  ${r.id}: ${r.why}`);
if (!c.rejected.length) console.log('no rejected definition');
if (rowsFile) {
  const rows = JSON.parse(readFileSync(rowsFile, 'utf8')) as (CallRow & { id: string })[];
  console.log(`\nthe ${rows.length} recorded call(s) of ${rowsFile}, under this copy:`);
  for (const r of rows) console.log(`  ${r.id}  ${resolve(c, r)?.kind ?? '(not labelled: refused or no write)'}`);
}
process.exit(c.rejected.length || c.problem ? 1 : 0);
