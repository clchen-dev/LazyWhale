import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkPackage } from '@lazywhale/plugin-host';
import { check, isCode, type LanguageFile } from '@lazywhale/language';
import type { CatalogPlugin, PluginCatalog } from '@ws/shared';
import { config } from '../config.ts';
import { logger } from './log.ts';

const log = logger('pluginCatalog');

/*
 * The plugins on the main branch of LazyWhale's own repository, for the search on Settings → All plugins. It only reads
 * their manifests (package.json and languages/*.json) and shows them: no plugin code is fetched, and nothing can be
 * installed from here. Everything in one answer comes from one commit, which the page names.
 *
 * GitHub is asked only when somebody opens the search, for the newest commit at most every ten minutes (without a login
 * it allows 60 questions an hour for the whole network). The files of a commit never change, so they are fetched once.
 * Without an answer the last list is shown, with when it is from.
 */

export const REPO = 'clchen-dev/LazyWhale';
const API = `https://api.github.com/repos/${REPO}`;
const FRESH_MS = 10 * 60_000;
const MAX_PLUGINS = 300, MAX_FILE = 256 * 1024;

interface Kept { commit: string; committedAt: string | null; at: string; plugins: CatalogPlugin[] }
let kept: Kept | null | undefined;
let running: Promise<PluginCatalog> | null = null;
/** The last failure, so that opening the search again and again does not use up what GitHub allows. */
let failed: { at: number; problem: NonNullable<PluginCatalog['problem']> } | null = null;

/** What reaches outside, so a test can stand in for it. */
let get = (url: string) => fetch(url, { headers: { accept: url.startsWith(API) ? 'application/vnd.github+json' : '*/*', 'user-agent': 'LazyWhale' }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
export function catalogForTest(g: typeof get) { get = g; kept = undefined; failed = null; running = null; }

const file = () => join(config.dataDir, 'plugin-catalog.json');
function last(): Kept | null {
  if (kept === undefined) { try { const k = JSON.parse(readFileSync(file(), 'utf8')) as Kept; kept = /^[0-9a-f]{40}$/.test(k.commit) && Array.isArray(k.plugins) ? k : null; } catch { kept = null; } }
  return kept;
}
async function keep(k: Kept) {
  kept = k;
  try { await mkdir(dirname(file()), { recursive: true }); await writeFile(`${file()}.new`, JSON.stringify(k), { mode: 0o600 }); await rename(`${file()}.new`, file()); } catch (e) { log.warn(`the list could not be kept: ${(e as Error).message}`); }
}

class Refused extends Error { constructor(readonly problem: NonNullable<PluginCatalog['problem']>, text: string) { super(text); } }
async function read(url: string): Promise<string> {
  const r = await get(url).catch((e: Error) => { throw new Refused('offline', e.message); });
  if (r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0')) throw new Refused('limit', `GitHub answered ${r.status}`);
  if (!r.ok) throw new Refused('answer', `GitHub answered ${r.status}`);
  const text = await r.text().catch((e: Error) => { throw new Refused('offline', e.message); });
  if (text.length > 8 * 1024 * 1024) throw new Refused('answer', 'the answer is too long');
  return text;
}
const json = async <T>(url: string): Promise<T> => { const t = await read(url); try { return JSON.parse(t) as T; } catch { throw new Refused('answer', 'GitHub did not answer with JSON'); } };

/** `f` for each, eight at a time. */
async function each<A, B>(list: A[], f: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, list.length) }, async () => { while (next < list.length) { const i = next++; out[i] = await f(list[i]!); } }));
  return out;
}

async function listAt(commit: string): Promise<CatalogPlugin[]> {
  const { tree, truncated } = await json<{ tree: { path: string; type: string; size?: number }[]; truncated: boolean }>(`${API}/git/trees/${commit}?recursive=1`);
  // Part of a list would hide plugins without a word.
  if (truncated || !Array.isArray(tree)) throw new Refused('answer', 'the list of files is not complete');
  const files = tree.filter((t) => t.type === 'blob' && (t.size ?? 0) <= MAX_FILE).map((t) => t.path);
  const folders = files.flatMap((p) => /^plugins\/([a-z0-9][a-z0-9-]*)\/package\.json$/.exec(p)?.[1] ?? []).slice(0, MAX_PLUGINS);
  const text = (path: string) => read(`https://raw.githubusercontent.com/${REPO}/${commit}/${path}`);
  const all = await each(folders, async (folder): Promise<CatalogPlugin | null> => {
    let pkg: unknown;
    const raw = await text(`plugins/${folder}/package.json`);
    try { pkg = JSON.parse(raw); } catch { return null; }
    const languages: Record<string, LanguageFile> = {};
    for (const p of files) {
      const code = p.startsWith(`plugins/${folder}/languages/`) ? /\/([^/]+)\.json$/.exec(p)?.[1] : undefined;
      if (!code || !isCode(code)) continue;
      const words = await text(p);
      try { const r = check(JSON.parse(words)); if (r.file && !r.problems.length) languages[code] = r.file; } catch { /* without this language */ }
    }
    const f = checkPackage(pkg, languages);
    if (!f) return null;
    const c = f.manifest.contributes ?? {};
    const kinds: CatalogPlugin['kinds'] = [...(c.executors?.length ? ['agent' as const] : []), ...(c.connectors?.length ? ['connector' as const] : []), ...(c.tools?.length ? ['tools' as const] : [])];
    return { id: f.manifest.id, name: f.manifest.displayName, description: f.manifest.description, version: f.version, tags: f.tags, kinds, permissions: f.manifest.permissions ?? [],
      // Written for a newer LazyWhale, or wrong: shown all the same, with that said.
      fits: f.problem === null, url: `https://github.com/${REPO}/tree/${commit}/plugins/${folder}` };
  });
  return all.filter((p): p is CatalogPlugin => !!p);
}

const answer = (k: Kept | null, problem: PluginCatalog['problem'] = null): PluginCatalog => ({ repo: REPO, commit: k?.commit ?? null, committedAt: k?.committedAt ?? null, at: k?.at ?? null, plugins: k?.plugins ?? [], problem });

async function load(): Promise<PluginCatalog> {
  const k = last();
  try {
    const head = await json<{ sha: string; commit?: { committer?: { date?: string } } }>(`${API}/commits/main`);
    if (!/^[0-9a-f]{40}$/.test(head.sha ?? '')) throw new Refused('answer', 'GitHub named no commit');
    const at = new Date().toISOString();
    const next = k?.commit === head.sha ? { ...k, at } : { commit: head.sha, committedAt: head.commit?.committer?.date ?? null, at, plugins: await listAt(head.sha) };
    await keep(next);
    failed = null;
    return answer(next);
  } catch (e) {
    const problem = e instanceof Refused ? e.problem : 'answer';
    log.warn(`the plugins on GitHub could not be listed: ${(e as Error).message}`);
    failed = { at: Date.now(), problem };
    return answer(k, problem);
  }
}

/** `again`: the user pressed Try again, so a failure of a moment ago does not count. */
export function pluginCatalog(again = false): Promise<PluginCatalog> {
  const k = last();
  if (k && !failed && Date.now() - Date.parse(k.at) < FRESH_MS) return Promise.resolve(answer(k));
  if (failed && !again && Date.now() - failed.at < 60_000) return Promise.resolve(answer(k, failed.problem));
  return (running ??= load().finally(() => { running = null; }));
}
