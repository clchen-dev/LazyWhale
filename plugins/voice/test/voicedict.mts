/*
 * The voice dictionary (plugins/voice/src/voiceDict.ts) on a throwaway data folder, with stand-in sources and a stand-in
 * Claude cleanup; no network, no model:
 * 1. Candidates: names, ACRONYMS, hyphen-joined words, two Capitalised Words and people come out; plain words,
 *    file names and URLs do not.
 * 2. A build writes a draft from what the sources gave; a source that fails is skipped and named; counts add up.
 * 3. Nothing is used before review. Saving the draft without the struck terms and with an added one writes the
 *    English master and the Chinese side, and removes the draft.
 * 4. Matching what was heard: a known mishearing (also a Chinese one), spacing and hyphens, a word a few letters off,
 *    a word that sounds alike (makita for Marquita, zenbox for sandbox); a three-letter term only as a whole word; the
 *    Chinese word for a term is not a hint.
 * 5. Whisper's terms: starred terms first, then the open task's (whole words), then the frequent useful ones (no
 *    people, no plain English words, no long names), the fixed words last, within the token budget.
 * 6. Stars: starring a term stores it; a saved draft keeps the stars of the list in use; a term you add is starred;
 *    voice.vocabulary counts as starred.
 * 7. Learning from your correction: the stretch you replaced with a term becomes how it is heard (English or Chinese),
 *    after the term's own mishearings; stop words, fillers, short words and common Chinese words are never learned.
 * 8. A rebuilt draft keeps what you put in: your terms and starred terms the rebuild missed, learned mishearings and
 *    stars show on the draft rows and are saved; star changes are add / remove, so one star never drops the others.
 * 9. A dictionary file that cannot be read is never saved over: the save says which file, learning stops.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx plugins/voice/test/voicedict.mts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DictEntry } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../../app/server/src/config.ts');
const { use } = await import('../src/host.ts');
use((await import('../../../app/server/test/lib/pluginctx.ts')).pluginCtx('voice'));
const d = await import('../src/voiceDict.ts');
const dir = join(config.dataDir, 'voice');

// 1.
const c = d.candidates([
  { source: 'jira', text: 'ClickHouse lag on api-server after the YugabyteDB upgrade; see https://grafana.example/d/abc and lazywhale.config.json' },
  { source: 'jira', text: 'ClickHouse merges slow in PCI tenant; api-server restart. Case Review page broken in Case Review list' },
  { source: 'confluence', text: 'Rule Engine notes for the web-platform: ClickHouse and api-server on PCI' },
  { source: 'jira', text: 'Robin Ellis', person: true },
  { source: 'repo', text: 'the the and replay replay replay replay replay postback' },
]);
const terms = new Map(c.map((x) => [x.term, x]));
for (const t of ['ClickHouse', 'api-server', 'PCI', 'Case Review', 'Robin Ellis', 'replay']) assert.ok(terms.has(t), `candidate ${t}`);
assert.equal(terms.get('ClickHouse')!.count, 3);
assert.deepEqual(terms.get('ClickHouse')!.sources.sort(), ['confluence', 'jira']);
assert.equal(terms.get('Robin Ellis')!.person, true);
for (const t of ['the', 'lazywhale.config.json', 'grafana', 'https', 'postback']) assert.ok(!terms.has(t), `not a candidate: ${t}`);

// 2.
const sources = {
  repo: async () => [{ source: 'repo' as const, text: 'web-platform api-server ClickHouse ClickHouse; web-platform and api-server' }],
  jira: async () => [{ source: 'jira' as const, text: 'ClickHouse tenant tenant tenant tenant tenant migration; Clickhouse too' }],
  confluence: async () => { throw new Error('401 from Confluence'); },
  slack: async () => [{ term: 'gwsc', count: 7 }, { term: 'tenant', count: 3, zh: '租户' }],
};
const seen: string[][] = [];
const cleanup = async (batch: { term: string; count: number }[]) => {
  seen.push(batch.map((b) => b.term));
  const has = (t: string) => batch.some((b) => b.term === t);
  const out: Partial<DictEntry & { from: string[] }>[] = [];
  if (has('ClickHouse')) out.push({ term: 'ClickHouse', kind: 'tech', heard: ['click house', 'clique house'], zh: null, zhHeard: [], from: ['ClickHouse', 'Clickhouse'] });
  if (has('api-server')) out.push({ term: 'api-server', kind: 'service', heard: ['API server'], zh: null, zhHeard: [], from: ['api-server'] });
  if (has('tenant')) out.push({ term: 'tenant', kind: 'concept', heard: [], zh: '租户', zhHeard: ['坦能特'], from: ['tenant'] });
  if (has('gwsc')) out.push({ term: 'gwsc', kind: 'service', heard: ['GWSC', 'and GSC'], zh: null, zhHeard: [], from: ['gwsc'] });
  if (has('web-platform')) out.push({ term: 'web-platform', kind: 'product', heard: ['web platform'], zh: null, zhHeard: [], from: ['web-platform'] });
  return out;
};
assert.equal(d.dictStatus().draft, null);
const b = await d.buildDraft(sources, cleanup, 2, 2);
assert.equal(b.state, 'done', b.error ?? '');
assert.match(b.step ?? '', /confluence: 401 from Confluence/, 'the failed source is named');
const st = d.dictStatus();
assert.ok(st.draft && st.draft.count === 5, `draft of 5, got ${st.draft?.count}`);
assert.deepEqual(st.draft.collected, { repo: 1, jira: 1, slack: 2 });
assert.ok(seen.length >= 3, 'cleaned up in batches');
const draft = d.dictEntries('draft');
const ch = draft.find((e) => e.term === 'ClickHouse')!;
assert.equal(ch.count, 4, 'ClickHouse and Clickhouse merged: 2 + 1 + 1');
assert.deepEqual(ch.sources.sort(), ['jira', 'repo']);
assert.equal(draft.find((e) => e.term === 'tenant')!.count, 5 + 3, 'Slack counts join the candidates');

// 3.
assert.equal(d.dictionary().length, 0, 'nothing is used before review');
assert.deepEqual(d.matchDict('please check click house'), []);
const saved = d.saveReviewed('draft', ['web-platform'], [{ term: 'LazyWhale', kind: 'product', heard: ['lazywhale', 'MOS'], zh: null }]);
assert.deepEqual(saved, { ok: true, count: 5 });
assert.ok(!existsSync(join(dir, 'dictionary.draft.json')), 'the draft is gone');
const en = JSON.parse(readFileSync(join(dir, 'dictionary.en.json'), 'utf8'));
const zh = JSON.parse(readFileSync(join(dir, 'dictionary.zh.json'), 'utf8'));
assert.ok(!en.entries.some((e: { term: string }) => e.term === 'web-platform'), 'struck');
assert.ok(en.entries.some((e: { term: string; sources: string[] }) => e.term === 'LazyWhale' && e.sources.includes('you')), 'added by you');
assert.ok(!('zh' in en.entries[0]), 'the English file has no Chinese fields');
assert.deepEqual(zh.entries.map((e: { term: string }) => e.term), ['tenant'], 'the Chinese file holds the terms with a Chinese side');
assert.equal(d.dictionary().find((e) => e.term === 'tenant')!.zh, '租户', 'the two files merge on read');
assert.equal(d.dictStatus().active!.count, 5);
assert.deepEqual(d.saveReviewed('draft', [], []), { ok: false, error: 'There is no draft to save' });
// Editing the list in use.
assert.deepEqual(d.saveReviewed('active', ['LazyWhale'], []), { ok: true, count: 4 });

// 4.
const hit = (raw: string) => d.matchDict(raw).map((h) => `${h.entry.term}<${h.heardAs}`);
assert.deepEqual(hit('the clique house table is slow'), ['ClickHouse<clique house']);
assert.deepEqual(hit('这个租户的配置'), [], 'the Chinese word for a term is not a hint');
assert.deepEqual(hit('看一下坦能特'), ['tenant<坦能特'], 'a Chinese mishearing is');
const spaced = hit('restart the API-Server and Click-House');
assert.ok(spaced.some((h) => h.startsWith('api-server<')) && spaced.some((h) => h.startsWith('ClickHouse<')), 'case, hyphens and spaces do not matter');
assert.deepEqual(hit('the clickhose lag'), ['ClickHouse<clickhose'], 'one letter off a long term');
assert.deepEqual(hit('nothing to see here'), []);
assert.ok(d.dictHints('clique house and 租户').some((l) => l === '- ClickHouse: tech (heard as "clique house")'));
assert.ok(!d.dictHints('clique house and 租户').some((l) => l.startsWith('- tenant')));
const sounds: DictEntry[] = [
  { term: 'Marquita', kind: 'tenant', heard: [], zh: null, zhHeard: [], count: 9, sources: ['slack'] },
  { term: 'sandbox', kind: 'concept', heard: [], zh: null, zhHeard: ['三包生'], count: 8, sources: ['slack'] },
  { term: 'ACH', kind: 'concept', heard: [], zh: null, zhHeard: [], count: 7, sources: ['jira'] },
];
const sh = (raw: string) => d.matchDict(raw, 30, sounds).map((h) => `${h.entry.term}<${h.heardAs}`);
assert.deepEqual(sh('makita 的 alert'), ['Marquita<makita'], 'sounds alike');
assert.deepEqual(sh('Markita 那边'), ['Marquita<markita']);
assert.deepEqual(sh('在 ZenBox 里测'), ['sandbox<zenbox'], 'z and s start the same');
assert.deepEqual(sh('在三包生里测'), ['sandbox<三包生']);
assert.deepEqual(sh('check each cache'), [], 'ACH only as a whole word');
assert.deepEqual(sh('the ACH file'), ['ACH<ACH']);
assert.deepEqual(sh('mark the data'), [], 'a much shorter word is not near');
assert.deepEqual(sh('market data'), ['Marquita<market'], 'a hint only: the cleanup keeps market when the sentence says market');

// 5.
const big: DictEntry[] = Array.from({ length: 200 }, (_, i) => ({ term: `term${i}`, kind: 'other', heard: [], zh: null, zhHeard: [], count: 200 - i, sources: ['jira'] }));
big.push({ term: 'YugabyteDB', kind: 'tech', heard: [], zh: null, zhHeard: [], count: 1, sources: ['jira'] });
big.push({ term: 'west2', kind: 'other', heard: [], zh: null, zhHeard: [], count: 0, sources: ['you'], pinned: true });
big.push({ term: 'tenant', kind: 'concept', heard: [], zh: null, zhHeard: [], count: 500, sources: ['jira'] });
big.push({ term: 'Robin Ellis', kind: 'person', heard: [], zh: null, zhHeard: [], count: 400, sources: ['jira'] });
big.push({ term: 'aws-west-prod-a', kind: 'other', heard: [], zh: null, zhHeard: [], count: 300, sources: ['jira'] });
big.push({ term: 'ach', kind: 'concept', heard: [], zh: null, zhHeard: [], count: 1, sources: ['jira'] });
const p = d.promptTerms(['LazyWhale', 'Claude'], 'Upgrade YugabyteDB on PCI for each customer', 60, big);
assert.deepEqual(p.slice(0, 2), ['west2', 'YugabyteDB'], 'starred first, then what the open task names');
assert.ok(!p.includes('ach'), 'a whole word only: not "ach" in "each"');
assert.equal(p[2], 'term0', 'then the most frequent useful terms');
for (const t of ['tenant', 'Robin Ellis', 'aws-west-prod-a']) assert.ok(!d.hotTerms(big).includes(t), `${t} is left out of the hot list`);
assert.ok(p.reduce((n, t) => n + d.tokensOf(t) + 1, 0) <= 61, 'within the token budget');
const roomy = d.promptTerms(['LazyWhale', 'Claude'], '', 2000, big);
assert.deepEqual(roomy.slice(-2), ['LazyWhale', 'Claude'], 'the fixed words come last');

// 6.
assert.deepEqual(d.saveReviewed('active', [], [], ['ClickHouse']), { ok: true, count: 4 });
assert.deepEqual(d.dictionary().filter((e) => e.pinned).map((e) => e.term), ['ClickHouse']);
assert.ok(JSON.parse(readFileSync(join(dir, 'dictionary.en.json'), 'utf8')).entries.find((e: { term: string }) => e.term === 'ClickHouse').pinned);
await d.buildDraft(sources, cleanup, 2, 2);
d.saveReviewed('draft', [], [{ term: 'Marquita', kind: 'tenant' }]);
assert.deepEqual(d.dictionary().filter((e) => e.pinned).map((e) => e.term).sort(), ['ClickHouse', 'Marquita'], 'the draft keeps the stars, and an added term is starred');
(config.voice as { vocabulary: string[] }).vocabulary = ['east1'];
assert.deepEqual(d.pinnedTerms().sort(), ['ClickHouse', 'Marquita', 'east1']);
(config.voice as { vocabulary: string[] }).vocabulary = [];

// 7.
assert.deepEqual(d.learnFromEdit('Makita 那边的 alert 又响了', 'Marquita 那边的 alert 又响了'), [{ term: 'Marquita', heard: 'Makita' }]);
assert.deepEqual(d.dictionary().find((e) => e.term === 'Marquita')!.heard, ['Makita']);
assert.deepEqual(d.matchDict('makita 又报警').map((h) => h.entry.term), ['Marquita'], 'matched exactly from now on');
assert.deepEqual(d.learnFromEdit('在 ZenBox 里测了', '在 ClickHouse 里测了'), [{ term: 'ClickHouse', heard: 'ZenBox' }]);
d.saveReviewed('active', [], [{ term: 'sandbox', kind: 'concept' }]);
assert.deepEqual(d.learnFromEdit('我在三包生测一下', '我在 sandbox 测一下'), [{ term: 'sandbox', heard: '三包生' }]);
assert.deepEqual(d.dictionary().find((e) => e.term === 'sandbox')!.zhHeard, ['三包生'], 'a Chinese mishearing goes to zhHeard');
assert.deepEqual(d.learnFromEdit('Makita 那边', 'Marquita 那边'), [], 'already known');
assert.deepEqual(d.learnFromEdit('fix the typo hre', 'fix the typo here'), [], 'not a dictionary term: nothing learned');
const chHeard = d.dictionary().find((e) => e.term === 'ClickHouse')!.heard;
assert.deepEqual([chHeard[0], chHeard.at(-1)], ['click house', 'ZenBox'], 'a learned mishearing goes after the curated ones');
assert.deepEqual(d.learnFromEdit('deploy it to the now', 'deploy it to sandbox now'), [], 'a stop word is not learned');
assert.deepEqual(d.learnFromEdit('deploy it to um now', 'deploy it to sandbox now'), [], 'a filler is not learned');
assert.deepEqual(d.learnFromEdit('deploy it to sun now', 'deploy it to sandbox now'), [], 'a short English word is not learned');
assert.deepEqual(d.learnFromEdit('然后这个挂了', '然后 sandbox 挂了'), [], 'a common Chinese word is not learned');
assert.deepEqual(d.learnFromEdit('然后三挂了', '然后 sandbox 挂了'), [], 'a single Chinese character is not learned');
assert.ok(!d.dictionary().find((e) => e.term === 'sandbox')!.heard.includes('the'));
assert.ok(d.learnable('zen box') && d.learnable('三包生') && !d.learnable('the') && !d.learnable('这个') && !d.learnable('那个就是'));

// 8.
d.saveReviewed('active', [], [], [], ['Marquita']);
assert.ok(!d.dictionary().find((e) => e.term === 'Marquita')!.pinned, 'unstarred');
d.saveReviewed('active', [], [], ['Marquita']);
await d.buildDraft(sources, cleanup, 2, 2);
const rebuilt = d.dictEntries('draft');
const row = (t: string) => rebuilt.find((e) => e.term === t);
assert.ok(row('Marquita')?.pinned && row('Marquita')!.heard.includes('Makita'), 'a starred term the rebuild missed shows on the draft, with what it learned');
assert.ok(row('sandbox')?.sources.includes('you'), 'a term you added shows on the draft');
assert.ok(row('ClickHouse')!.pinned, 'a draft row shows the star of the list in use');
assert.ok(row('ClickHouse')!.heard.includes('ZenBox'), 'a draft row keeps the learned mishearing');
assert.ok(!row('tenant')!.pinned);
assert.deepEqual(d.saveReviewed('draft', ['web-platform'], [], ['tenant']), { ok: true, count: 6 }, 'the 5 draft terms and your 2, less the struck one');
assert.deepEqual(d.dictionary().filter((e) => e.pinned).map((e) => e.term).sort(), ['ClickHouse', 'Marquita', 'sandbox', 'tenant'], 'starring one term in a draft keeps every other star');
assert.ok(d.dictionary().find((e) => e.term === 'Marquita')!.heard.includes('Makita'), 'the learned mishearing is saved');
assert.ok(d.dictionary().find((e) => e.term === 'ClickHouse')!.heard.includes('ZenBox'));
await d.buildDraft(sources, cleanup, 2, 2);
assert.deepEqual(d.saveReviewed('draft', ['Marquita'], [], [], ['tenant']), { ok: true, count: 6 });
assert.ok(!d.dictionary().some((e) => e.term === 'Marquita'), 'a struck term still goes');
assert.deepEqual(d.dictionary().filter((e) => e.pinned).map((e) => e.term).sort(), ['ClickHouse', 'sandbox']);

// 9.
const enFile = join(dir, 'dictionary.en.json');
const before = readFileSync(enFile, 'utf8');
writeFileSync(enFile, before.slice(0, 40));
assert.deepEqual(d.dictionary(), [], 'a broken file reads as empty');
const refused = d.saveReviewed('active', [], [{ term: 'yuga', kind: 'tech' }]);
assert.equal(refused.ok, false);
assert.match(refused.error ?? '', /dictionary\.en\.json cannot be read/);
assert.deepEqual(d.learnFromEdit('在 ZenBox 里', '在 ClickHouse 里'), []);
assert.equal(readFileSync(enFile, 'utf8'), before.slice(0, 40), 'the broken file is left as it was');
writeFileSync(enFile, before);
assert.equal(d.saveReviewed('active', [], []).ok, true, 'saves again once the file reads');

console.log('voicedict: all passed');
process.exit(0);
