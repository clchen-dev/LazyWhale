// Known security problems in what LazyWhale is built from: the npm packages that run (the server, the pet's window, the
// browser tool), the crates of the Mac app and the Python packages of the voice plugin, asked from the OSV database (osv.dev).
//   node scripts/audit.mjs            the problems, and exit 1 when one is high or critical and not in the list below
//   node scripts/audit.mjs --all      the npm packages only used to build and test as well
// It sends the names and versions of open source packages, nothing else. It does not know the programs the Mac app carries
// (Node, tmux, ripgrep: pinned in scripts/mac-app.sh), nor a problem nobody has reported.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = join(fileURLToPath(import.meta.url), '../..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');

export const NPM = ['app/package-lock.json', 'app/desktop/package-lock.json', 'app/server/local-tools/chrome/package-lock.json'];

/** Looked at and left as they are: id → until when, and why. After that day it counts again. */
const LEFT = {
};

export function npmPackages(lock, all) {
  return Object.entries(JSON.parse(lock).packages)
    .filter(([k, v]) => k.includes('node_modules/') && !v.link && v.version && (all || !(v.dev || v.devOptional)))
    .map(([k, v]) => ({ ecosystem: 'npm', name: v.name ?? k.slice(k.lastIndexOf('node_modules/') + 13), version: v.version }));
}
export const crates = (lock) => [...lock.matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry/g)].map(([, name, version]) => ({ ecosystem: 'crates.io', name, version }));
export const pythons = (text) => [...text.matchAll(/^([A-Za-z0-9][\w.-]*)==([^\s;\\]+)/gm)].map(([, name, version]) => ({ ecosystem: 'PyPI', name, version }));

/** low, moderate, high, critical; "unknown" when the entry says none, which counts as high: somebody has to look. */
export const severity = (v) => String(v.database_specific?.severity ?? (v.database_specific?.informational || v.affected?.some((a) => a.database_specific?.informational) ? 'notice' : 'unknown')).toLowerCase();
export const stops = (found, left, today) => found.filter((f) => ['high', 'critical', 'unknown'].includes(f.severity) && !(left[f.id] && left[f.id].until >= today));

const ask = async (path, body) => {
  const r = await fetch(`https://api.osv.dev/v1/${path}`, { ...(body && { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`osv.dev answered ${r.status}`);
  return r.json();
};

async function main() {
  const list = [...NPM.flatMap((f) => npmPackages(read(f), process.argv.includes('--all'))), ...crates(read('app/mac/Cargo.lock')), ...pythons(read('plugins/voice/src/qwen-requirements.txt'))];
  const seen = new Map(list.map((p) => [`${p.ecosystem} ${p.name} ${p.version}`, p]));
  const packages = [...seen.values()], hits = [];
  for (let i = 0; i < packages.length; i += 500) {
    const part = packages.slice(i, i + 500);
    const { results } = await ask('querybatch', { queries: part.map((p) => ({ package: { ecosystem: p.ecosystem, name: p.name }, version: p.version })) });
    results.forEach((r, n) => { for (const v of r.vulns ?? []) hits.push({ ...part[n], id: v.id }); });
  }
  const about = new Map(await Promise.all([...new Set(hits.map((h) => h.id))].map(async (id) => [id, await ask(`vulns/${id}`)])));
  const found = hits.map((h) => { const v = about.get(h.id); return { ...h, severity: severity(v), what: v.summary ?? String(v.details ?? '').split('\n')[0].slice(0, 140) }; });
  const today = new Date().toISOString().slice(0, 10), bad = stops(found, LEFT, today);
  const count = (e) => packages.filter((p) => p.ecosystem === e).length;
  console.log(`${packages.length} packages (npm ${count('npm')}, crates ${count('crates.io')}, Python ${count('PyPI')}), ${found.length} known problems`);
  for (const f of found) console.log(`${bad.includes(f) ? 'STOP' : LEFT[f.id] ? 'left' : 'note'}  ${f.severity.padEnd(8)}  ${f.name} ${f.version}  ${f.id}  ${f.what}${LEFT[f.id] ? `  (until ${LEFT[f.id].until}: ${LEFT[f.id].why})` : ''}`);
  if (bad.length) { console.error(`${bad.length} to fix: update the package, or write in LEFT in scripts/audit.mjs why it does not touch LazyWhale.`); process.exitCode = 1; }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
