/*
 * Checks a connector plugin the way LazyWhale runs it: its manifest, its own process, a test, and three looks. It uses a
 * throwaway data folder and no LazyWhale that is running, and only reads the app.
 *
 *   npm run connector -- <plugin folder> [setting=value …]
 *   npm run connector -- <plugin folder> --manifest     only the manifest: nothing of the plugin runs
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2), only = args.includes('--manifest');
const [folder, ...given] = args.filter((a) => a !== '--manifest');
if (!folder) { console.error('Which plugin folder? npm run connector -- <folder> [setting=value …]'); process.exit(2); }
const dir = resolve(process.env.INIT_CWD ?? '.', folder);
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-check-'));
mkdirSync(join(tmp, 'plugins'));
symlinkSync(dir, join(tmp, 'plugins', basename(dir)));
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ voice: { enabled: false }, signals: { notify: false }, plugins: { voice: false } }));
Object.assign(process.env, { LAZYWHALE_DATA: join(tmp, 'data'), LAZYWHALE_MEMORY: join(tmp, 'memory'), LAZYWHALE_CONFIG: join(tmp, 'config.json') });

let bad = 0;
const ok = (s: string) => console.log(`ok    ${s}`);
const no = (s: string) => { bad++; console.log(`WRONG ${s}`); };
const note = (s: string) => console.log(`      ${s}`);
const why = (e: unknown) => (e as Error).message;

const { discover } = await import('../app/packages/plugin-host/src/index.ts');
const { appProblem } = await import('../app/packages/plugin-sdk/src/index.ts');
const roots = [{ dir: join(tmp, 'plugins'), builtIn: false }];
const f = discover(roots)[0];
if (!f) no('package.json has no "lazywhale" part');
else if (f.problem) no(`manifest: ${f.problem}`);
else if (!f.manifest.contributes?.connectors?.length) no('manifest: contributes.connectors is missing');
else ok(`manifest: ${f.id} ${f.version}`);

if (f && !bad && !only) {
  const x = await import('../app/server/src/core/extensions.ts');
  const list = await import('../app/server/src/core/connectorList.ts');
  const { lookAt, whoAt } = await import('../app/server/src/core/appConnectors.ts');
  const { ingest } = await import('../app/server/src/plugins/watchers/watchers.ts');
  x.loadExtensions({ log: (level, t) => { if (level === 'error') note(t); }, roots });
  x.startExtensions();
  try {
    const own = new Map((f.manifest.contributes?.settings ?? []).map((s) => [s.key, s.type]));
    const patch = Object.fromEntries(given.map((g) => { const at = g.indexOf('='), k = g.slice(0, at), v = g.slice(at + 1); return [k, own.get(k) === 'number' ? Number(v) : own.get(k) === 'boolean' ? v === 'true' : v]; }));
    if (given.length) x.setPluginSettings(f.id, patch);
    for (const p of list.parts()) {
      const c = list.cadenceOf(p.id);
      note(`${p.id}: ${list.sourceTitle(p.id).en}${p.watch ? `, looked at every ${c.workMin} to ${c.workMax} min in work hours` : ', nothing to watch'}`);
      try { ok(`${p.id}: test, signed in as ${await whoAt(p.id) ?? '(no name)'}`); } catch (e) { no(`${p.id}: test: ${why(e)}`); }
      if (!p.watch) continue;
      try {
        const first = await lookAt(p.id), ids = first.signals.map((m) => m.id);
        ok(`${p.id}: first look, ${ids.length} messages${first.baseline ? ', a baseline (nobody is told)' : ''}`);
        if (!first.baseline) no(`${p.id}: the first look is not a baseline: everything that was there before would be announced`);
        if (new Set(ids).size !== ids.length) no(`${p.id}: two messages have the same id`);
        const again = new Set((await lookAt(p.id)).signals.map((m) => m.id));
        // The same place read twice, as after a restart in the middle: the same ids, or the user hears of things twice.
        if (ids.some((id) => !again.has(id))) no(`${p.id}: the same look done again gives other ids`); else ok(`${p.id}: the same look again gives the same ids`);
        ingest(p.id, first);
        const next = await lookAt(p.id), twice = next.signals.filter((m) => ids.includes(m.id));
        ok(`${p.id}: next look, ${next.signals.length} messages${twice.length ? `, ${twice.length} of them known (they are stored once)` : ''}`);
        if (next.baseline) no(`${p.id}: the next look is a baseline again: new messages would never be announced`);
        for (const m of next.signals.slice(0, 5)) note(`${m.at}  ${m.kind}  ${m.title.slice(0, 80)}`);
      } catch (e) {
        const a = appProblem(e);
        no(`${p.id}: look: ${why(e)}${a?.kind === 'rate-limit' ? ` (LazyWhale would wait ${a.ms / 1000} s)` : a ? ' (LazyWhale would stop and ask the user to sign in)' : ''}`);
      }
    }
  } catch (e) { no(why(e)); } finally { await x.stopExtensions(); }
}
rmSync(tmp, { recursive: true, force: true });
console.log(bad ? `\n${bad} wrong` : '\nAll well.');
process.exit(bad ? 1 : 0);
