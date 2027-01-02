#!/usr/bin/env node
// Moves an older install's settings into the config home (docs/CONFIG.md):
//   node scripts/config-migrate.mjs [--dry-run] [--force] [path/to/lazywhale.config.json]
// It reads the repo's git-ignored lazywhale.config.json (or the file you name) and writes, in LAZYWHALE_HOME (~/.config/lazywhale):
//   lazywhale.json            the general sections (me, workspace, claude, limits, gate, …)
//   plugins/<id>.json    one file per plugin section that is set (signals, voice, inbox, …)
//   secrets/jira-token   a copy of ~/.local/state/moss/jira-token, if there is one and no copy yet (never printed)
// Folders are mode 700, files 600. Nothing is deleted: once LazyWhale runs fine on the new files, remove the old ones yourself.
// It refuses when lazywhale.json is already there, unless --force.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Keep equal to PLUGIN_SECTIONS in app/server/src/config.ts (app/server/test/system/config.mts checks it). */
export const PLUGIN_SECTIONS = ['signals', 'voice', 'inbox', 'follow', 'memory', 'status', 'ui', 'feedback', 'update', 'dispatch', 'pets', 'desktop', 'work'];

export function plan(src, home) {
  const all = JSON.parse(readFileSync(src, 'utf8'));
  const general = {};
  const plugins = {};
  for (const [k, v] of Object.entries(all)) (PLUGIN_SECTIONS.includes(k) ? plugins : general)[k] = v;
  const files = [{ path: join(home, 'lazywhale.json'), json: general }, ...Object.entries(plugins).map(([k, v]) => ({ path: join(home, 'plugins', `${k}.json`), json: v }))];
  const oldToken = join(process.env.LAZYWHALE_DATA ?? join(homedir(), '.local/state/moss'), 'jira-token');
  const token = existsSync(oldToken) && !existsSync(join(home, 'secrets', 'jira-token')) ? { from: oldToken, to: join(home, 'secrets', 'jira-token') } : null;
  return { files, token };
}

export function apply(p, home) {
  for (const d of [home, join(home, 'plugins'), join(home, 'secrets')]) { mkdirSync(d, { recursive: true }); chmodSync(d, 0o700); }
  for (const f of p.files) { mkdirSync(dirname(f.path), { recursive: true }); writeFileSync(f.path, `${JSON.stringify(f.json, null, 2)}\n`, { mode: 0o600 }); chmodSync(f.path, 0o600); }
  if (p.token) { copyFileSync(p.token.from, p.token.to); chmodSync(p.token.to, 0o600); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run');
  const force = args.includes('--force');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const src = resolve(args.find((a) => !a.startsWith('--')) ?? join(root, 'lazywhale.config.json'));
  const home = resolve((process.env.LAZYWHALE_HOME ?? '~/.config/lazywhale').replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(src)) { console.error(`No ${src}: nothing to move.`); process.exit(1); }
  if (existsSync(join(home, 'lazywhale.json')) && !force) { console.error(`${join(home, 'lazywhale.json')} is already there; add --force to overwrite it.`); process.exit(1); }
  const p = plan(src, home);
  for (const f of p.files) console.log(`${dry ? 'would write' : 'write'} ${f.path} (${Object.keys(f.json).join(', ') || 'empty'})`);
  if (p.token) console.log(`${dry ? 'would copy' : 'copy'} the Jira token to ${p.token.to} (mode 600; the old file stays)`);
  if (!dry) { apply(p, home); console.log(`Done. Restart LazyWhale; Settings → About should show ${join(home, 'lazywhale.json')}. Then delete ${src} yourself.`); }
}
