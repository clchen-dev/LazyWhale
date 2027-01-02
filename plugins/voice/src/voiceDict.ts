import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DictEntry, DictKind, DictSource, DictStatus } from '@lazywhale/voice-contract';
import { cfg, chinese, ctx, dataDir } from './host.ts';

/*
 * The voice dictionary: the team's own words (services, tools, tenants, ticket prefixes, colleagues' names, the
 * concepts said in English inside Chinese) so voice input gets them right. Two files in dataDir/voice, never in git
 * (they hold tenant names):
 *   dictionary.en.json  the master list: term, kind, how a recognizer mishears it, how often it came up, where
 *   dictionary.zh.json  the Chinese side: the Chinese word colleagues use for a term, and how it comes out in Chinese
 * Built in the background from the workspace docs and the words LazyWhale reads for it in Jira, Confluence and Slack
 * (ctx.work, app/server/src/signals/words.ts), then cleaned up by Claude in batches into dictionary.draft.json.
 * Nothing is used until the user has reviewed the draft in Settings → Voice input and saved it.
 *
 * Use (voice.ts): Whisper's prompt keeps ~224 tokens, so it gets the terms of the open task and then the most frequent
 * ones (promptTerms); the Claude cleanup gets the entries whose term, mishearing or Chinese word appears in what was
 * heard (matchDict), never the whole list.
 */

const DIR = () => join(dataDir(), 'voice');
const EN = () => join(DIR(), 'dictionary.en.json');
const ZH = () => join(DIR(), 'dictionary.zh.json');
const DRAFT = () => join(DIR(), 'dictionary.draft.json');

const KINDS: DictKind[] = ['product', 'service', 'tool', 'tech', 'concept', 'tenant', 'person', 'project', 'other'];

interface EnFile { approvedAt: string; builtAt: string | null; entries: { term: string; kind: DictKind; heard: string[]; count: number; sources: DictSource[]; pinned?: boolean }[] }
interface ZhFile { approvedAt: string; entries: { term: string; zh: string | null; heard: string[] }[] }
interface DraftFile { builtAt: string; collected: Record<string, number>; entries: DictEntry[] }

function writeAtomic(file: string, data: unknown) {
  mkdirSync(DIR(), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  renameSync(tmp, file);
}
const readJson = <T,>(file: string): T | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; } };

/**
 * A dictionary file that is there but cannot be read (cut short, edited by hand): voice input reads it as empty, and
 * nothing is saved over it, or the next save would write that empty list back and lose every term. Null when both
 * files read (or are not there yet).
 */
export function brokenFile(): string | null {
  for (const f of [EN(), ZH()]) {
    if (!existsSync(f)) continue;
    try { JSON.parse(readFileSync(f, 'utf8')); } catch { return f; }
  }
  return null;
}
const brokenError = (f: string) => `${f} cannot be read; fix it or remove it, then save again`;

// ---------- the list in use ----------

let cache: { key: string; entries: DictEntry[]; en: EnFile | null } | null = null;
const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };

/** The saved dictionary (both files merged by term), read again when either file changes. Empty before the first save. */
export function dictionary(): DictEntry[] {
  const key = `${mtime(EN())}:${mtime(ZH())}`;
  if (cache?.key === key) return cache.entries;
  const en = readJson<EnFile>(EN());
  const zh = new Map((readJson<ZhFile>(ZH())?.entries ?? []).map((z) => [z.term, z]));
  const entries = (en?.entries ?? []).map((e): DictEntry => ({ ...e, zh: zh.get(e.term)?.zh ?? null, zhHeard: zh.get(e.term)?.heard ?? [] }));
  cache = { key, entries, en };
  return entries;
}

/** Writes the reviewed list as the two files (English master, Chinese side). */
export function saveDictionary(entries: DictEntry[], builtAt: string | null) {
  const bad = brokenFile();
  if (bad) throw new Error(brokenError(bad));
  const at = new Date().toISOString();
  const clean = dedupe(entries.map(normEntry).filter((e): e is DictEntry => !!e)).sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
  writeAtomic(EN(), { approvedAt: at, builtAt, entries: clean.map(({ term, kind, heard, count, sources, pinned }) => ({ term, kind, heard, count, sources, ...(pinned ? { pinned: true } : {}) })) } satisfies EnFile);
  writeAtomic(ZH(), { approvedAt: at, entries: clean.filter((e) => e.zh || e.zhHeard.length).map((e) => ({ term: e.term, zh: e.zh, heard: e.zhHeard })) } satisfies ZhFile);
  cache = null;
  return clean.length;
}

/**
 * The draft waiting for review, or the list in use. The draft is shown as it will be saved (withYours): with your own
 * terms, the mishearings the list in use learned, and its stars.
 */
export function dictEntries(which: 'draft' | 'active'): DictEntry[] {
  if (which === 'active') return dictionary();
  const d = readJson<DraftFile>(DRAFT());
  return d ? withYours(d.entries) : [];
}

/**
 * A rebuilt draft joined with what you put into the list in use: every term you added or starred stays (the rebuild
 * may not have found it), a term in both keeps the mishearings the list in use has (yours and the learned ones come
 * first, so the cap of six never drops them) and its star. Everything else comes from the draft.
 */
function withYours(draft: DictEntry[], active = dictionary()): DictEntry[] {
  const mine = new Map(active.map((e) => [e.term.toLowerCase(), e]));
  const inDraft = new Set(draft.map((e) => e.term.toLowerCase()));
  const merged = draft.map((e): DictEntry => {
    const a = mine.get(e.term.toLowerCase());
    if (!a) return { ...e, pinned: false };
    return {
      ...e, zh: e.zh ?? a.zh, heard: [...new Set([...a.heard, ...e.heard])].slice(0, 6), zhHeard: [...new Set([...a.zhHeard, ...e.zhHeard])].slice(0, 4),
      sources: [...new Set([...e.sources, ...a.sources])], pinned: !!a.pinned,
    };
  });
  const kept = active.filter((a) => !inDraft.has(a.term.toLowerCase()) && (a.pinned || a.sources.includes('you')));
  return [...merged, ...kept];
}

/**
 * Saves what the user reviewed: the draft (or the list in use) without the terms they struck, plus the ones they
 * added. Saving the draft replaces the list in use and removes the draft; your own terms, learned mishearings and stars
 * carry over (withYours). Stars change only by `star` / `unstar` (the terms you starred or unstarred on the page), so
 * a review that never showed a star cannot remove it. A term the user adds is starred.
 */
export function saveReviewed(which: 'draft' | 'active', drop: string[], add: Partial<DictEntry>[], star: string[] = [], unstar: string[] = []): { ok: boolean; count?: number; error?: string } {
  const bad = brokenFile();
  if (bad) return { ok: false, error: brokenError(bad) };
  const base = which === 'draft' ? readJson<DraftFile>(DRAFT()) : null;
  if (which === 'draft' && !base) return { ok: false, error: 'There is no draft to save' };
  const rows = base ? withYours(base.entries) : dictionary();
  const gone = new Set(drop.map((t) => t.toLowerCase()));
  const stars = new Set(rows.filter((e) => e.pinned).map((e) => e.term.toLowerCase()));
  for (const t of star) stars.add(t.toLowerCase());
  for (const t of unstar) stars.delete(t.toLowerCase());
  const kept = rows.filter((e) => !gone.has(e.term.toLowerCase())).map((e) => ({ ...e, pinned: stars.has(e.term.toLowerCase()) }));
  const added = add.map((a) => normEntry({ ...a, count: a.count ?? 0, sources: ['you'], pinned: true })).filter((e): e is DictEntry => !!e);
  const count = saveDictionary([...added, ...kept], base?.builtAt ?? cache?.en?.builtAt ?? readJson<EnFile>(EN())?.builtAt ?? null);
  if (which === 'draft') rmSync(DRAFT(), { force: true });
  return { ok: true, count };
}

function normEntry(e: Partial<DictEntry>): DictEntry | null {
  const term = String(e.term ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!term) return null;
  const list = (v: unknown, n: number) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter((x) => x && x.toLowerCase() !== term.toLowerCase()))].slice(0, n);
  const zh = typeof e.zh === 'string' && e.zh.trim() ? e.zh.trim().slice(0, 30) : null;
  return {
    term, kind: KINDS.includes(e.kind as DictKind) ? (e.kind as DictKind) : 'other', heard: list(e.heard, 6), zh, zhHeard: list(e.zhHeard, 4),
    count: Math.max(0, Math.round(Number(e.count) || 0)), sources: [...new Set((e.sources ?? []).filter((s) => ['repo', 'jira', 'confluence', 'slack', 'you'].includes(s)))] as DictSource[],
    ...(e.pinned ? { pinned: true } : {}),
  };
}

/** One entry per term (case-insensitive): counts add up, mishearings and sources join. */
function dedupe(entries: DictEntry[]): DictEntry[] {
  const by = new Map<string, DictEntry>();
  for (const e of entries) {
    const k = e.term.toLowerCase();
    const o = by.get(k);
    if (!o) { by.set(k, { ...e }); continue; }
    o.count += e.count;
    o.heard = [...new Set([...o.heard, ...e.heard])].slice(0, 6);
    o.zhHeard = [...new Set([...o.zhHeard, ...e.zhHeard])].slice(0, 4);
    o.zh = o.zh ?? e.zh;
    o.sources = [...new Set([...o.sources, ...e.sources])];
    if (e.pinned) o.pinned = true;
    if (o.kind === 'other') o.kind = e.kind;
  }
  return [...by.values()];
}

// ---------- use in voice input ----------

/** Lower case, without spaces, hyphens, underscores and dots: "Click House", "click-house" and "clickhouse" meet. */
export const squash = (s: string) => s.toLowerCase().replace(/[\s\-_.·]+/g, '');
const cjk = (s: string) => /[㐀-鿿]/.test(s);

/** The starred terms (Settings → Voice input) and `voice.vocabulary`: the words that must reach the recognizer. */
export function pinnedTerms(entries = dictionary()): string[] {
  return [...new Set([...cfg().vocabulary, ...entries.filter((e) => e.pinned).map((e) => e.term)])];
}

let plain: Set<string> | null = null;
/**
 * A plain English word the recognizer already spells right (tenant, rule, case): no help in its short prompt. Lower case,
 * letters only, and in the system word list (/usr/share/dict/words, read once). Without the list, nothing is plain.
 */
export function ordinary(term: string): boolean {
  if (!/^[a-z]+( [a-z]+)*$/.test(term)) return false;
  if (!plain) { try { plain = new Set(readFileSync('/usr/share/dict/words', 'utf8').split('\n').map((w) => w.trim().toLowerCase())); } catch { plain = new Set(); } }
  return term.split(' ').every((w) => plain!.has(w));
}

/**
 * The entries worth naming to the recognizer and the cleanup step, most frequent first: not people (kept for the
 * cleanup's matching only), not plain English words nobody mishears, not long names said in parts (aws-west-prod-a).
 */
export function hotTerms(entries = dictionary(), max = 80): string[] {
  return entries.filter((e) => e.kind !== 'person' && !(ordinary(e.term) && !e.heard.length) && e.term.length <= 16 && (e.term.match(/-/g)?.length ?? 0) < 2)
    .sort((a, b) => b.count - a.count).slice(0, max).map((e) => e.term);
}

/** A rough count of Whisper tokens: about one per three Latin letters or digits, one per Chinese character. */
export const tokensOf = (s: string) => Math.ceil((s.match(/[A-Za-z0-9]/g)?.length ?? 0) / 3) + (s.match(/[^\x00-\x7f]/g)?.length ?? 0) + (s.match(/[\s,.:;!?-]/g)?.length ?? 0) / 2;

/** Whether `term` appears in `text` as a whole word (not "ach" inside "each"). */
const hasWord = (text: string, term: string) => new RegExp(`(?<![a-z0-9])${term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(text.toLowerCase());

/**
 * Terms for Whisper's prompt, within `budget` tokens joined with ", ". Whisper follows the start of its word list best,
 * so the order is: the starred terms, the dictionary terms the open task's title and goal name (whole words), the
 * dictionary's most frequent useful terms, then `last` (the fixed product words, which it mostly gets right anyway).
 */
export function promptTerms(last: string[], context: string, budget = 150, entries = dictionary()): string[] {
  const named = context ? entries.filter((e) => e.term.length >= 3 && e.kind !== 'person' && hasWord(context, e.term)).map((e) => e.term) : [];
  const ordered = [...new Set([...pinnedTerms(entries), ...named, ...hotTerms(entries, 200), ...last])];
  const out: string[] = [];
  let used = 0;
  for (const t of ordered) {
    const add = tokensOf(t) + (out.length ? 1 : 0);
    if (used + add > budget) continue;
    out.push(t);
    used += add;
  }
  return out;
}

/** Levenshtein distance, stopping early past `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]!);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

export interface DictHit { entry: DictEntry; heardAs: string }

/**
 * A key for how a word sounds: lower case, ph → f, ck → k, q and c → k, z → s, vowels after the first letter dropped,
 * doubled letters made single. "makita", "markita" and "marquita" come close; "zenbox" and "sandbox" too.
 */
export function soundKey(w: string): string {
  const s = w.toLowerCase().replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/[qc]/g, 'k').replace(/z/g, 's');
  return (s[0] ?? '') + s.slice(1).replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1');
}
const SAME_START: Record<string, string> = { z: 's', s: 'z', k: 'c', c: 'k', q: 'k' };

/**
 * The entries that may be meant in what the recognizer wrote, most frequent first, at most `max`:
 * - its term or a known mishearing appears in the text (spaces and hyphens ignored); a three-letter one only as a
 *   whole word; a Chinese mishearing counts (三包生 for sandbox), the Chinese word for the term does not (it made the
 *   cleanup turn 模型 into "models");
 * - or a word or two of the text, about as long, is close to a term of five letters or more: up to 30% of its letters
 *   off (at most 2), or the same sound key give or take one letter, starting with the same letter (or z/s, c/k). It is
 *   a hint: the cleanup step replaces the word only when the sentence fits ("market" stays market).
 */
export function matchDict(raw: string, max = 30, entries = dictionary()): DictHit[] {
  if (!raw.trim() || !entries.length) return [];
  const text = squash(raw);
  const words = raw.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const grams = new Set<string>();
  for (let i = 0; i < words.length; i++) { grams.add(words[i]!); if (i + 1 < words.length) grams.add(words[i]! + words[i + 1]!); }
  const single = new Set(words);
  const hits: DictHit[] = [];
  for (const e of entries) {
    let as: string | null = null;
    for (const f of [e.term, ...e.heard, ...e.zhHeard]) {
      const s = squash(f);
      if (cjk(f) ? s.length >= 2 && text.includes(s) : s.length > 3 ? text.includes(s) : s.length === 3 && hasWord(raw, f)) { as = f; break; }
    }
    const t = squash(e.term);
    if (!as && t.length >= 5 && /^[a-z0-9]+$/.test(t)) {
      const lim = Math.min(2, Math.max(1, Math.floor(t.length * 0.3)));
      const kt = soundKey(t);
      for (const g of grams) {
        if (g.length < 4 || g === t || Math.abs(g.length - t.length) > 2) continue;
        if (g[0] !== t[0] && g[0] !== SAME_START[t[0]!]) continue;
        // The sound key only on single words: two words run together ("mark the") sound like nothing.
        if (distance(g, t, lim) <= lim || (single.has(g) && kt.length >= 3 && distance(soundKey(g), kt, kt.length >= 4 ? 1 : 0) <= (kt.length >= 4 ? 1 : 0))) { as = g; break; }
      }
    }
    if (as) hits.push({ entry: e, heardAs: as });
  }
  return hits.sort((a, b) => b.entry.count - a.entry.count).slice(0, max);
}

/** Lines for the cleanup prompt: the term and how it was heard, when that differs. */
export function dictHints(raw: string, max = 30): string[] {
  return matchDict(raw, max).map(({ entry: e, heardAs }) => {
    const as = squash(heardAs) === squash(e.term) ? '' : ` (heard as "${heardAs}")`;
    return `- ${e.term}: ${e.kind}${as}`;
  });
}

/** One run of tokens: a Latin word or number, or one Chinese character. */
const tokens = (s: string) => s.match(/[A-Za-z0-9][A-Za-z0-9.\-_]*|[\u3400-\u9fff]/g) ?? [];

/** Common Chinese words and fillers (the ones the cleanup step drops too): never learned as how a term is heard. */
const ZH_COMMON = ['这个', '那个', '就是', '然后', '对吧', '一下', '什么', '怎么', '我们', '你们', '他们', '这里', '那里', '这边', '那边',
  '当前', '还是', '但是', '因为', '所以', '可以', '没有', '不是', '是不是', '一个', '这样', '那样', '的话', '其实', '已经',
  '的', '了', '在', '是', '我', '你', '他', '她', '它', '这', '那', '个', '也', '都', '就', '还', '又', '吧', '啊', '呢', '嗯', '哦', '把', '给', '和', '跟'];
/** English fillers the cleanup step drops, besides the stop words. */
const EN_FILLER = new Set(['um', 'uh', 'erm', 'hmm', 'mm', 'ah', 'oh', 'yeah', 'like']);

/** Whether a Chinese stretch is made only of common words and fillers (这个, 然后这个). */
function zhCommon(s: string): boolean {
  let rest = s;
  while (rest) {
    const w = ZH_COMMON.filter((c) => rest.startsWith(c)).sort((x, y) => y.length - x.length)[0];
    if (!w) return false;
    rest = rest.slice(w.length);
  }
  return true;
}

/**
 * Whether a replaced stretch can be how a term is misheard: not only stop words or fillers ("the", "um"), not a short
 * English word (under four letters), not only common Chinese words (这个), not a single Chinese character.
 */
export function learnable(heard: string): boolean {
  if (/[\u3400-\u9fff]/.test(heard) && !/[A-Za-z0-9]/.test(heard)) { const z = heard.replace(/\s+/g, ''); return z.length >= 2 && !zhCommon(z); }
  const words = heard.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return squash(heard).length >= 4 && !words.every((w) => STOP.has(w) || EN_FILLER.has(w));
}

/**
 * Learns from a correction: the text the edit box showed (`shown`: what the recognizer wrote, or the cleaned-up text)
 * and what the user finally inserted (`edited`). Where a stretch of the shown text was replaced by a dictionary term,
 * that stretch is how the term is misheard (when learnable: no stop words, fillers or short words): it is added after
 * the term's own `heard` (or `zhHeard` when Chinese), so the next time it is matched exactly. Returns what it learned.
 */
export function learnFromEdit(shown: string, edited: string, entries = dictionary()): { term: string; heard: string }[] {
  if (brokenFile()) return [];
  const a = tokens(shown), b = tokens(edited);
  if (!a.length || !b.length || a.length > 400 || b.length > 400) return [];
  // Longest common subsequence on tokens (case-insensitive), then the replaced stretches between the matches.
  const eq = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();
  const L: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i]![j] = eq(a[i]!, b[j]!) ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const swaps: { from: string[]; to: string[] }[] = [];
  let i = 0, j = 0, from: string[] = [], to: string[] = [];
  const flush = () => { if (from.length && to.length) swaps.push({ from, to }); from = []; to = []; };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && eq(a[i]!, b[j]!)) { flush(); i++; j++; }
    else if (j < b.length && (i >= a.length || L[i]![j + 1]! >= L[i + 1]![j]!)) to.push(b[j++]!);
    else from.push(a[i++]!);
  }
  flush();
  const byTerm = new Map(entries.map((e) => [squash(e.term), e]));
  const learned: { term: string; heard: string }[] = [];
  for (const s of swaps) {
    const e = byTerm.get(squash(s.to.join(' ')));
    if (!e) continue;
    const zh = s.from.every((x) => cjk(x));
    const heard = zh ? s.from.join('') : s.from.join(' ');
    if (!heard || heard.length > 16 || squash(heard) === squash(e.term) || !learnable(heard)) continue;
    const list = zh ? e.zhHeard : e.heard;
    if (list.some((h) => squash(h) === squash(heard))) continue;
    learned.push({ term: e.term, heard });
  }
  if (learned.length) {
    const next = entries.map((e) => {
      const mine = learned.filter((l) => l.term === e.term);
      if (!mine.length) return e;
      const zh = mine.filter((l) => cjk(l.heard)).map((l) => l.heard), en = mine.filter((l) => !cjk(l.heard)).map((l) => l.heard);
      // After the term's own mishearings; when the list is full, the last of them makes room.
      const after = (own: string[], got: string[], cap: number) => (got.length ? [...own.slice(0, Math.max(0, cap - got.length)), ...got].slice(-cap) : own);
      return { ...e, heard: after(e.heard, en, 6), zhHeard: after(e.zhHeard, zh, 4) };
    });
    saveDictionary(next, cache?.en?.builtAt ?? readJson<EnFile>(EN())?.builtAt ?? null);
  }
  return learned;
}

// ---------- building the draft ----------

/** One collected text and where it came from. */
export interface Collected { source: DictSource; text: string; person?: boolean }

const STOP = new Set(`a about above after again against all also am an and any are as at be because been before being below between both but by can
could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just
let me more most my no nor not now of off on once only or other our ours out over own same she should so some such than that the their theirs them
then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your
yours yes ok okay hi hello thanks thank please new old add added adds adding update updated updates updating fix fixed fixes fixing use used uses
using make made makes run runs running get gets got set sets one two three first last next see need needs needed want wants like also still
check checked checks way back via per vs etc e g ie get go going done do does work works working issue issues ticket tickets change changes
changed test tests testing tested time times day days week weeks month months year years today yesterday tomorrow`.split(/\s+/));
const EXT = /\.(json|md|ts|tsx|js|mjs|java|ya?ml|sh|sql|py|txt|xml|html|css|png|jpg|log|csv|properties|gradle|lock)$/i;

/**
 * Candidate words and phrases from the collected texts, with counts and sources: identifiers that look like names
 * (CamelCase, ACRONYMS, hyphen-or_underscore-joined, letters with digits), other words that are not plain English
 * function words and come up often, two Capitalised Words in a row, and people's names. Claude picks from these.
 */
export function candidates(texts: Collected[], limit = 3000): { term: string; count: number; sources: DictSource[]; person: boolean }[] {
  const tally = new Map<string, { forms: Map<string, number>; count: number; sources: Set<DictSource>; person: boolean; strong: boolean }>();
  const bump = (form: string, source: DictSource, strong: boolean, person = false) => {
    const k = form.toLowerCase();
    let t = tally.get(k);
    if (!t) { t = { forms: new Map(), count: 0, sources: new Set(), person, strong }; tally.set(k, t); }
    t.forms.set(form, (t.forms.get(form) ?? 0) + 1);
    t.count++;
    t.sources.add(source);
    t.strong ||= strong;
    t.person ||= person;
  };
  for (const { source, text, person } of texts) {
    if (person) { const n = text.trim(); if (n && n.length <= 40) bump(n, source, true, true); continue; }
    const clean = text.replace(/https?:\/\/\S+/g, ' ').replace(/`{1,3}[^`]*`{1,3}/g, (m) => m.replace(/[`]/g, ' '));
    for (const m of clean.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*/g)) {
      const w = m[0];
      if (w.length < 2 || w.length > 40 || EXT.test(w)) continue;
      const strong = /[a-z][A-Z]/.test(w) || /^[A-Z]{2,10}s?$/.test(w) || /[-_]/.test(w) || (/\d/.test(w) && /[A-Za-z]{2}/.test(w));
      if (!strong && (STOP.has(w.toLowerCase()) || w.length < 4)) continue;
      bump(w, source, strong);
    }
    // Two Capitalised Words in a row ("Case Review", "Rule Engine"): names said as one.
    for (const m of clean.matchAll(/\b([A-Z][a-z]{2,})\s+([A-Z][a-z]{2,})\b/g)) if (!STOP.has(m[1]!.toLowerCase()) && !STOP.has(m[2]!.toLowerCase())) bump(`${m[1]} ${m[2]}`, source, true);
  }
  const rows = [...tally.values()]
    .filter((t) => t.person || (t.strong ? t.count >= 2 : t.count >= 5))
    .map((t) => ({ term: [...t.forms].sort((a, b) => b[1] - a[1])[0]![0], count: t.count, sources: [...t.sources], person: t.person, strong: t.strong }));
  // Names first among equals; then by count. Plain words fill what is left of the limit.
  const strong = rows.filter((r) => r.strong || r.person).sort((a, b) => b.count - a.count).slice(0, Math.round(limit * 0.75));
  const plain = rows.filter((r) => !r.strong && !r.person).sort((a, b) => b.count - a.count).slice(0, limit - strong.length);
  return [...strong, ...plain].map(({ strong: _s, ...r }) => r);
}

/** The build's progress, for the settings page. Kept in memory: one build at a time, in this process. */
let build: DictStatus['build'] = { state: 'idle', step: null, startedAt: null, finishedAt: null, error: null };
const step = (s: string) => { build = { ...build, step: s }; };

export function dictStatus(): DictStatus {
  const en = existsSync(EN()) ? readJson<EnFile>(EN()) : null;
  const draft = existsSync(DRAFT()) ? readJson<DraftFile>(DRAFT()) : null;
  return {
    active: en ? { count: en.entries.length, approvedAt: en.approvedAt, builtAt: en.builtAt } : null,
    draft: draft ? { count: draft.entries.length, builtAt: draft.builtAt, collected: draft.collected } : null,
    build, dir: DIR(),
  };
}

export interface Sources {
  repo: () => Promise<Collected[]>;
  jira: () => Promise<Collected[]>;
  confluence: () => Promise<Collected[]>;
  slack: () => Promise<{ term: string; count: number; zh?: string | null }[]>;
}

/** Claude's cleanup of one batch of candidates. */
export type Cleanup = (batch: { term: string; count: number; person: boolean }[]) => Promise<Partial<DictEntry & { from: string[] }>[]>;

/**
 * Collects, picks candidates, has Claude clean them up in batches and writes the draft. A source that fails is
 * skipped with its error in the step line; the build fails only when nothing at all was collected.
 */
export async function buildDraft(sources: Sources = liveSources(), cleanup: Cleanup = claudeCleanup, batchSize = 150, parallel = 3): Promise<DictStatus['build']> {
  if (build.state === 'running') return build;
  build = { state: 'running', step: 'Starting', startedAt: new Date().toISOString(), finishedAt: null, error: null };
  const skipped: string[] = [];
  try {
    const texts: Collected[] = [];
    const collected: Record<string, number> = {};
    for (const [name, f] of [['repo', sources.repo], ['jira', sources.jira], ['confluence', sources.confluence]] as const) {
      step(`Reading ${name}`);
      try { const got = await f(); texts.push(...got); collected[name] = got.length; } catch (e) { skipped.push(`${name}: ${(e as Error).message.slice(0, 120)}`); }
    }
    step('Reading Slack (one Claude run)');
    let slack: { term: string; count: number; zh?: string | null }[] = [];
    try { slack = await sources.slack(); collected.slack = slack.length; } catch (e) { skipped.push(`slack: ${(e as Error).message.slice(0, 120)}`); }
    const cands = candidates(texts);
    // Slack's terms join the candidates (Claude already picked them from the messages).
    const byKey = new Map(cands.map((c) => [c.term.toLowerCase(), c]));
    for (const s of slack) {
      const term = String(s.term ?? '').trim();
      if (!term) continue;
      const c = byKey.get(term.toLowerCase());
      if (c) { c.count += Number(s.count) || 1; if (!c.sources.includes('slack')) c.sources.push('slack'); }
      else { const n = { term, count: Number(s.count) || 1, sources: ['slack'] as DictSource[], person: false }; cands.push(n); byKey.set(term.toLowerCase(), n); }
    }
    if (!cands.length) throw new Error(`Nothing collected${skipped.length ? `: ${skipped.join('; ')}` : ''}`);
    const batches: (typeof cands)[] = [];
    for (let i = 0; i < cands.length; i += batchSize) batches.push(cands.slice(i, i + batchSize));
    const out: DictEntry[] = [];
    let done = 0;
    const worker = async () => {
      for (;;) {
        const b = batches.shift();
        if (!b) return;
        step(`Claude is sorting the candidates (${done}/${done + batches.length + 1} batches)`);
        let kept: Awaited<ReturnType<Cleanup>> = [];
        try { kept = await cleanup(b.map(({ term, count, person }) => ({ term, count, person }))); } catch (e) { skipped.push(`a batch: ${(e as Error).message.slice(0, 120)}`); }
        const look = new Map(b.map((c) => [c.term.toLowerCase(), c]));
        for (const k of kept) {
          const from = [...new Set([k.term, ...(k.from ?? [])].map((x) => String(x ?? '').toLowerCase()))].map((x) => look.get(x)).filter(Boolean) as typeof b;
          const e = normEntry({ ...k, count: from.reduce((n, c) => n + c.count, 0) || 1, sources: [...new Set(from.flatMap((c) => c.sources))] });
          if (e) out.push(e);
        }
        done++;
      }
    };
    await Promise.all(Array.from({ length: parallel }, worker));
    const entries = dedupe(out).sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
    if (!entries.length) throw new Error(`Claude kept no terms${skipped.length ? ` (${skipped.join('; ')})` : ''}`);
    writeAtomic(DRAFT(), { builtAt: new Date().toISOString(), collected, entries } satisfies DraftFile);
    build = { ...build, state: 'done', step: skipped.length ? `Done; skipped ${skipped.join('; ')}` : 'Done', finishedAt: new Date().toISOString() };
  } catch (e) {
    build = { ...build, state: 'failed', error: (e as Error).message.slice(0, 400), finishedAt: new Date().toISOString() };
  }
  return build;
}

// ---------- the live sources ----------

/** The workspace's own docs: CLAUDE.md, README and docs/*.md of the workspace and of each repo in it, and folder names. */
async function repoTexts(): Promise<Collected[]> {
  const out: Collected[] = [];
  const roots = [ctx.config.get<string>('workspace.repo'), ctx.config.get<string>('root')].filter((r) => r && existsSync(r));
  const skip = /(^|\/)(node_modules|\.git|dist|build|target|\.claude\/worktrees|WT__[^/]*|LOCAL__[^/]*|tmp|vendor)(\/|$)/;
  let bytes = 0;
  const walk = (root: string, dir: string, depth: number) => {
    let items: string[] = [];
    try { items = readdirSync(dir); } catch { return; }
    for (const name of items) {
      const p = join(dir, name);
      const rel = relative(root, p);
      if (skip.test(rel) || name.startsWith('.') && name !== '.claude') continue;
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (depth <= 1) out.push({ source: 'repo', text: name }); if (depth < 4) walk(root, p, depth + 1); continue; }
      if (!/\.md$/i.test(name) || st.size > 400_000 || bytes > 25_000_000) continue;
      try { const t = readFileSync(p, 'utf8'); bytes += t.length; out.push({ source: 'repo', text: t }); } catch { /* unreadable */ }
    }
  };
  for (const r of roots) walk(r, r, 0);
  return out;
}

/** The user's tickets or pages of the last year (ctx.work), whose sign-ins stay with LazyWhale. */
async function workTexts(source: 'jira' | 'confluence'): Promise<Collected[]> {
  const out: Collected[] = [];
  for await (const some of ctx.work.texts(source)) for (const t of some) out.push({ source, ...t });
  return out;
}

const liveSources = (): Sources => ({ repo: repoTexts, jira: () => workTexts('jira'), confluence: () => workTexts('confluence'), slack: () => ctx.work.slackTerms() });

const CLEANUP_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['entries'],
  properties: {
    entries: {
      type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['term', 'kind', 'heard', 'zh', 'zhHeard', 'from'],
        properties: {
          term: { type: 'string' }, kind: { type: 'string', enum: KINDS }, heard: { type: 'array', items: { type: 'string' } },
          zh: { type: ['string', 'null'] }, zhHeard: { type: 'array', items: { type: 'string' } }, from: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

const claudeCleanup: Cleanup = async (batch) => {
  const { me: ME, role: ROLE } = ctx.env;
  const prompt = `You are building the vocabulary list of a speech recognizer (Whisper, then a Claude cleanup) used by ${ME} (${ROLE}). ${chinese() ? `${ME} speaks Mandarin mixed with English technical terms, and English.` : `${ME} does not dictate in Chinese: leave zh null and zhHeard empty.`}
Below are candidates found in the team's Jira tickets, Confluence pages, Slack and code docs, with how often each came up (person: a colleague's name from Jira).

Keep a candidate only when it is the team's own vocabulary that a general speech recognizer would likely get wrong or misspell:
product, service, repo and tool names; infrastructure and technology names; internal concepts used as names; customer or tenant names; ticket prefixes and acronyms said out loud; colleagues' names.
Also keep ordinary English words that are the team's core concepts and are said in English${chinese() ? ' inside Chinese speech' : ''} (tenant, rule, feature, case, replay, postback, checkpoint).
Drop ordinary words, code identifiers nobody says out loud (variable and function names, file names, config keys), version numbers, ticket numbers, sentence fragments.

For each one you keep:
- term: how it should be typed (the usual spelling and case: ClickHouse, api-server, YugabyteDB).
- kind: product | service | tool | tech | concept | tenant | person | project | other.
- heard: up to 4 ways a recognizer writes it wrongly when it is said in English (sound-alikes: "click house", "yoga bite"; empty when unlikely).
- zh: the Chinese word Chinese-speaking colleagues use for it, only if they use one (tenant → 租户, rule → 规则); else null.
- zhHeard: up to 3 ways a Chinese recognizer writes the English word said inside Chinese, only when likely; else empty.
- from: every candidate (exactly as listed) this entry stands for: merge case and spelling variants of one term into one entry.

Candidates (term, count):
${batch.map((c) => `${c.term}\t${c.count}${c.person ? '\tperson' : ''}`).join('\n')}`;
  const { entries } = await ctx.models.json<{ entries?: Partial<DictEntry & { from: string[] }>[] }>({ prompt, schema: CLEANUP_SCHEMA, timeoutMs: 6 * 60_000 });
  return entries ?? [];
};
