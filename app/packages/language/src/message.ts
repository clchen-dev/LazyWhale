/*
 * One text of a language file, with its parameters: a small part of ICU MessageFormat, which translation tools know.
 *
 *   {name}                                        the value
 *   {n, plural, one {1 file} other {{n} files}}   by number, with the language's own plural rules; =0 matches exactly
 *   {on, select, yes {on} other {off}}            by value: true is "yes", false or nothing is "no"
 *   '{' '}' and ''                                a plain brace, a plain apostrophe where one would start a quote
 *
 * A "#" is a plain character (ICU reads it as the number inside a plural). Docs: docs/LANGUAGES.md.
 */
export type Value = string | number | boolean | null | undefined;
export type Values = Readonly<Record<string, Value>>;
export type Node = string | { arg: string } | { arg: string; kind: 'plural' | 'select'; cases: Record<string, Node[]> };

export function parse(text: string): Node[] {
  let i = 0;
  const fail = (why: string): never => { throw new Error(`${why} at ${i} in: ${text.slice(0, 120)}`); };
  const space = () => { while (/\s/.test(text[i] ?? '')) i++; };
  const word = () => { space(); const m = /^(=\d+|[A-Za-z_]\w*)/.exec(text.slice(i)); if (!m) return fail('a name is missing'); i += m[0].length; space(); return m[0]; };
  const nodes = (inner: boolean): Node[] => {
    const out: Node[] = [];
    let s = '';
    const flush = () => { if (s) out.push(s); s = ''; };
    for (; i < text.length;) {
      const c = text[i]!;
      if (c === "'" && text[i + 1] === "'") { s += "'"; i += 2; }
      else if (c === "'" && (text[i + 1] === '{' || text[i + 1] === '}')) {
        for (i++; ; i++) {
          if (i >= text.length) fail('a quote is not closed');
          if (text[i] !== "'") s += text[i];
          else if (text[i + 1] === "'") { s += "'"; i++; } else { i++; break; }
        }
      } else if (c === '}') { if (!inner) fail('a "}" too many'); break; }
      else if (c === '{') { flush(); i++; out.push(arg()); }
      else { s += c; i++; }
    }
    flush();
    return out;
  };
  const arg = (): Node => {
    const name = word();
    if (text[i] === '}') { i++; return { arg: name }; }
    if (text[i++] !== ',') fail('"," or "}" is missing');
    const kind = word();
    if (kind !== 'plural' && kind !== 'select') return fail(`"${kind}" is not known`);
    if (text[i++] !== ',') fail('"," is missing');
    const cases: Record<string, Node[]> = Object.create(null) as Record<string, Node[]>;
    for (space(); text[i] !== '}';) {
      const key = word();
      if (text[i++] !== '{') fail('"{" is missing');
      cases[key] = nodes(true);
      if (text[i++] !== '}') fail('"}" is missing');
      space();
    }
    i++;
    if (!cases.other) fail('the "other" case is missing');
    return { arg: name, kind, cases };
  };
  return nodes(false);
}

/** The names a text uses, sorted. */
export function names(list: readonly Node[], into = new Set<string>()): string[] {
  for (const n of list) if (typeof n !== 'string') { into.add(n.arg); if ('cases' in n) for (const c of Object.values(n.cases)) names(c, into); }
  return [...into].sort();
}

const rules = new Map<string, Intl.PluralRules>();
const ruleOf = (locale: string) => { let r = rules.get(locale); if (!r) rules.set(locale, r = new Intl.PluralRules(locale)); return r; };

export function format(list: readonly Node[], values: Values, locale: string): string {
  let out = '';
  for (const n of list) {
    if (typeof n === 'string') { out += n; continue; }
    const v = Object.hasOwn(values, n.arg) ? values[n.arg] : `{${n.arg}}`;
    if (!('cases' in n)) { out += `${v}`; continue; }
    const pick = n.kind === 'plural' ? n.cases[`=${v}`] ?? n.cases[ruleOf(locale).select(Number(v))]
      : n.cases[v === true ? 'yes' : v === false || v === null || v === undefined ? 'no' : `${v}`];
    out += format(pick ?? n.cases.other!, values, locale);
  }
  return out;
}
