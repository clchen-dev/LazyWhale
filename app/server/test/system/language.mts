/*
 * The language files (docs/LANGUAGES.md): every language has the same texts with the same values in them, every text the
 * code asks for is there and gets the values it names, and a language of your own can be added as one file.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check, format, names, parse, texts, type LanguageFile } from '@lazywhale/language';

const ROOT = resolve(import.meta.dirname, '../../../..');
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
const files = (dir: string, end: RegExp): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).flatMap((e) =>
  e.name === 'node_modules' || e.name === 'dist' ? [] : e.isDirectory() ? files(join(dir, e.name), end) : end.test(e.name) ? [join(dir, e.name)] : []);

// ---------- the message format ----------
const say = (text: string, v = {}, l = 'en-US') => format(parse(text), v, l);
assert.equal(say('{n} {n, plural, one {task} other {tasks}}', { n: 1 }), '1 task');
assert.equal(say('{n} {n, plural, one {task} other {tasks}}', { n: 3 }), '3 tasks');
assert.equal(say('{a, select, yes {on} other {off}}', { a: true }), 'on');
assert.equal(say('{a, select, yes {on} other {off}}', { a: false }), 'off');
assert.equal(say('No value: {gone}.'), 'No value: {gone}.', 'a value nobody gave stays visible');
assert.equal(say("It's $'{'NAME'}'"), "It's ${NAME}");
assert.throws(() => parse('{n, plural, one {task}'), 'a text that does not close is refused');
const two = texts([{ $language: { name: 'X', english: 'X', locale: 'fr' }, a: 'un' } as LanguageFile, { $language: { name: 'English', english: 'English', locale: 'en' }, a: 'one', b: 'two' } as LanguageFile]);
assert.deepEqual([two('a'), two('b'), two('none')], ['un', 'two', 'none'], 'what a language lacks is said in English; an unknown key shows as itself');

// ---------- the files ----------
const problems: string[] = [], asks = new Map<object, Map<string, Set<string>>>();
/** A folder of language files: all with the same keys and the same values in every text. Returns the English one. */
function folder(dir: string, at: string): Record<string, unknown> {
  const all = Object.fromEntries(readdirSync(dir).map((f) => [f.replace('.json', ''), json(join(dir, f))])), en = all.en!;
  for (const [code, f] of Object.entries(all)) {
    problems.push(...check(f).problems.map((p) => `${at}/${code}: ${p}`));
    for (const k of Object.keys(en)) if (!(k in f)) problems.push(`${at}/${code}: no "${k}"`);
    for (const [k, v] of Object.entries(f)) {
      if (k === '$language') continue;
      if (!(k in en)) { problems.push(`${at}/${code}: "${k}" is not in en.json`); continue; }
      // One language may use a value another leaves out; whoever asks for the text has to give them all (see uses()).
      for (const n of names(parse(v as string))) (asks.get(en) ?? asks.set(en, new Map()).get(en)!).set(k, (asks.get(en)!.get(k) ?? new Set()).add(n));
    }
  }
  return en;
}
const core = folder(join(ROOT, 'languages'), 'languages');
assert.ok(Object.keys(core).length > 2000);

// ---------- what the code asks for ----------
/** The names given in the object that starts at `i` (just behind its "{"); null when it holds a spread. */
function given(s: string, i: number): Set<string> | null {
  const out = new Set<string>();
  let depth = 0, quote = '', start = true;
  for (; i < s.length; i++) {
    const c = s[i]!;
    if (!depth && start) {
      const n = /^\s*(\w+)\s*([:,}])/.exec(s.slice(i, i + 80));
      if (n) { out.add(n[1]!); i += n[0].length - 2; start = false; continue; }
      if (/^\s*\.\.\./.test(s.slice(i, i + 20))) return null;
    }
    if (quote) {
      if (c === '\\') i++;
      else if (quote === '`' && c === '$' && s[i + 1] === '{') { let d = 1; i += 2; while (d) { d += s[i] === '{' ? 1 : s[i] === '}' ? -1 : 0; i++; } i--; } else if (c === quote) quote = '';
    } else if (/['"`]/.test(c)) quote = c;
    else if (/[([{]/.test(c)) depth++;
    else if (/[)\]}]/.test(c)) { if (!depth) return out; depth--; } else if (c === ',' && !depth) start = true;
  }
  return out;
}
/** The keys a folder of code uses; each one is in the file and gets every value its text names. */
function uses(dirs: string[], en: Record<string, unknown>, at: string) {
  const used = new Set<string>(), made: RegExp[] = [];
  for (const f of dirs.flatMap((d) => files(d, /\.(ts|tsx|json)$/))) {
    if (/\/languages\//.test(f)) continue;
    const s = readFileSync(f, 'utf8').replace(/^\s*(\*|\/\/|\/\*).*$/gm, ''), name = f.slice(ROOT.length + 1);
    if (f.endsWith('package.json')) { for (const m of s.matchAll(/"%([\w.-]+)%"/g)) { used.add(m[1]!); if (!(m[1]! in en)) problems.push(`${name}: %${m[1]}% is not in ${at}`); } continue; }
    for (const m of s.matchAll(/(?<![\w$])(?:tr|every|say|textIn)\(\s*(?:lang\(\), |code, )?'([\w.-]+)'(\)|,\s*\{|)/g)) {
      const key = m[1]!;
      if (!(key in en)) { if (at !== 'languages' || key.includes('.')) problems.push(`${name}: "${key}" is not in ${at}`); continue; }
      const want = asks.get(en)?.get(key) ?? [], got = m[2] === ')' ? new Set<string>() : m[2] ? given(s, m.index + m[0].length) : null;
      if (got) for (const n of want) if (!got.has(n)) problems.push(`${name}: "${key}" needs {${n}}`);
    }
    for (const m of s.matchAll(/['"]([\w-]+(?:\.[\w-]+)*)['"]/g)) used.add(m[1]!);
    for (const m of s.matchAll(/`([\w-]+\.[\w.-]*)\$\{[^`]*`/g)) made.push(new RegExp(`^${m[1]!.replace(/\./g, '\\.')}`));
  }
  for (const k of Object.keys(en)) if (k !== '$language' && !used.has(k) && !made.some((r) => r.test(k))) problems.push(`${at}: "${k}" is used nowhere`);
}
uses([join(ROOT, 'app/server/src'), join(ROOT, 'app/web/src'), join(ROOT, 'app/packages'), join(ROOT, 'app/shared')], core, 'languages');
for (const d of [...readdirSync(join(ROOT, 'plugins')).map((x) => join(ROOT, 'plugins', x)), join(ROOT, 'docs/examples/connector')]) {
  if (!existsSync(join(d, 'package.json'))) continue;
  const at = d.slice(ROOT.length + 1);
  assert.ok(existsSync(join(d, 'languages/en.json')), `${at} has its texts in languages/`);
  uses([d], folder(join(d, 'languages'), `${at}/languages`), `${at}/languages`);
}
assert.deepEqual(problems, []);

// ---------- a language of your own ----------
const { config } = await import('../../src/config.ts');
const { every, isLanguage, languageFile, languages, rereadLanguages, textIn } = await import('../../src/languages.ts');
const own = join(config.dataDir, 'languages');
mkdirSync(own, { recursive: true });
assert.deepEqual(languages().map((l) => [l.code, l.name, l.own]), [['zh', '简体中文', false], ['en', 'English', false]]);
const word = (key: string, text: string) => ({ $language: { name: 'Français', english: 'French', locale: 'fr-FR' }, [key]: text });
writeFileSync(join(own, 'fr.json'), JSON.stringify(word('common.taskNumber', 'Tâche {n}')));
writeFileSync(join(own, 'en.json'), JSON.stringify(word('common.taskNumber', 'not this')));
writeFileSync(join(own, 'de.json'), '{ "a": ');
writeFileSync(join(own, 'notes.json'), '{}');
const said: string[] = [], warn = console.warn;
console.warn = (x: string) => { said.push(x); };
rereadLanguages();
console.warn = warn;
assert.ok(isLanguage('fr') && !isLanguage('de') && !isLanguage('notes') && !isLanguage('../fr'));
assert.ok(said.some((x) => x.includes('de.json')), 'a file that cannot be read is named in the log');
assert.deepEqual([textIn('fr', 'common.taskNumber', { n: 4 }), textIn('en', 'common.taskNumber', { n: 4 })], ['Tâche 4', 'Task-4'], 'the languages LazyWhale comes with stay as they are');
assert.equal(textIn('fr', 'common.tasks'), textIn('en', 'common.tasks'));
assert.equal(every('common.taskNumber', { n: 4 }).fr, 'Tâche 4');
assert.equal(languageFile('fr')!.$language.locale, 'fr-FR');
const { getSettings, setSettings } = await import('../../src/settings.ts') as { getSettings: () => { lang: string }; setSettings: (p: object) => unknown };
setSettings({ lang: 'fr' });
assert.equal(getSettings().lang, 'fr', 'it can be chosen in the settings');
// "System": this computer's language, the first of its list that there is; English when there is none.
const { readSystemLanguage } = await import('../../src/core/systemLanguage.ts'), { rereadSettings } = await import('../../src/settings.ts'), { kv } = await import('../../src/db.ts');
const system = async (said: string) => { process.env.LAZYWHALE_SYSTEM_LANG = said; await readSystemLanguage(); rereadSettings(); return getSettings().lang; };
setSettings({ langChoice: 'system' });
assert.deepEqual([await system('zh-Hans-CA,en-CA'), await system('en-CA,zh-Hans-CA'), await system('de-DE,fr-FR,en-US'), await system('de-DE'), await system('')], ['zh', 'en', 'fr', 'en', 'en']);
setSettings({ reviewLimit: 2 });
assert.equal(await system('zh-Hans-CN'), 'zh', 'another switch does not pin the language');
setSettings({ langChoice: 'nope' });
assert.equal(await system('zh-Hans-CN'), 'zh', 'a language there is not changes nothing');
setSettings({ langChoice: 'en' });
assert.equal(await system('zh-Hans-CN'), 'en', 'one that was picked stays');
kv.set('settings', { lang: 'en' }); assert.equal(await system('zh-Hans-CN'), 'en', 'picked before there was "System": stays');
kv.set('settings', {}); assert.equal(await system('zh-Hans-CN'), 'zh', 'nothing picked: the system');
delete process.env.LAZYWHALE_SYSTEM_LANG; await readSystemLanguage();
console.log('language ok');
