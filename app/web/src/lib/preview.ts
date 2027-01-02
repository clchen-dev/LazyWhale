/*
 * What a card shows of a text before it goes out. It is the text as its readers will see it, with one rule on top:
 * nothing of it is left out or reworded. What the formatting would hide (an HTML comment, where a link goes, a part of
 * a Jira document this page has no form for) is written out instead. Tested in app/web/test/preview.mts.
 */

/** A Jira document (ADF). */
type Adf = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Adf[] };

/** Attributes that only say how a thing looks, or are Jira's own bookkeeping. */
const LOOKS = new Set(['localId', 'layout', 'width', 'height', 'widthType', 'colspan', 'rowspan', 'colwidth', 'background', 'isNumberColumnEnabled', 'displayMode', 'color', 'style']);
/** A part with no form of its own: what it is and everything it says, in brackets. */
function named(n: Adf): string {
  const said = Object.entries(n.attrs ?? {}).filter(([k, v]) => !LOOKS.has(k) && v !== null && v !== '')
    .map(([k, v]) => (k === 'text' || k === 'url' ? String(v) : `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`));
  return `[${[n.type ?? '?', said.join(', ')].filter(Boolean).join(': ')}]`;
}
const BARE = new Set(['paragraph', 'listItem', 'table', 'tableCell', 'tableHeader', 'mediaGroup', 'mediaSingle', 'layoutSection', 'layoutColumn', 'taskList', 'decisionList']);

/** A Jira document as the text it posts as, in Markdown. */
export function adfText(n: Adf, depth = 0): string {
  const kids = (sep = '') => (n.content ?? []).map((c) => adfText(c, depth)).join(sep);
  switch (n.type) {
    case 'doc': return kids('\n\n');
    case 'text': {
      const href = n.marks?.find((m) => m.type === 'link')?.attrs?.href;
      const t = n.text ?? '';
      return typeof href === 'string' && href !== t ? `[${t}](${href})` : n.marks?.some((m) => m.type === 'code') ? `\`${t}\`` : t;
    }
    case 'mention': return String(n.attrs?.text ?? n.attrs?.id ?? '@?');
    case 'hardBreak': return '\n';
    case 'rule': return '---';
    case 'emoji': return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
    case 'inlineCard': case 'blockCard': case 'embedCard': return typeof n.attrs?.url === 'string' ? n.attrs.url : named(n);
    case 'date': {
      const at = new Date(Number(n.attrs?.timestamp));
      return n.attrs?.timestamp === undefined || Number.isNaN(at.getTime()) ? named(n) : at.toISOString().slice(0, 10);
    }
    case 'heading': return `${'#'.repeat(Number(n.attrs?.level ?? 3))} ${kids()}`;
    case 'codeBlock': return `\`\`\`\n${kids()}\n\`\`\``;
    case 'bulletList': case 'orderedList':
      return (n.content ?? []).map((li, i) => `${'  '.repeat(depth)}${n.type === 'orderedList' ? `${i + 1}.` : '-'} ${(li.content ?? []).map((c) => adfText(c, depth + 1)).join('\n')}`).join('\n');
    case 'taskItem': case 'decisionItem': return `- ${n.attrs?.state === 'DONE' ? '[x] ' : n.type === 'taskItem' ? '[ ] ' : ''}${kids()}`;
    case 'blockquote': return kids('\n').split('\n').map((l) => `> ${l}`).join('\n');
    case 'tableRow': return kids(' | ');
    default: {
      const inner = kids(n.type === 'paragraph' ? '' : '\n');
      // A part this page does not know: named with what it says, in front of what is in it.
      return BARE.has(n.type ?? '') ? inner : [named(n), n.text ?? '', inner].filter(Boolean).join('\n');
    }
  }
}

/**
 * A payload a person cannot read as it stands (a JSON body). A Jira document (ADF) is turned into the text it posts
 * as, so the card shows what the comment will say; any other JSON has no readable form and stays folded on the card.
 */
export function readable(payload: string): { machine: boolean; text: string | null } {
  const t = payload.trim();
  if (!/^[{[]/.test(t)) return { machine: false, text: null };
  try {
    const j = JSON.parse(t) as Adf;
    if (j && j.type === 'doc' && Array.isArray(j.content)) return { machine: true, text: adfText(j) };
    return { machine: true, text: null };
  } catch { return { machine: false, text: null }; }
}

/**
 * A JSON body that sets fields (a Jira edit: {"fields": {...}} or a flat object) as "field: value" rows, so an edit is
 * read before it is approved; it used to say only "data for a program". Rich text (a Jira document) is shown as the
 * text it posts as. Null when the JSON is not an object of fields.
 */
export function fieldsOf(payload: string): { name: string; value: string }[] | null {
  let j: unknown;
  try { j = JSON.parse(payload.trim()); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const top = j as Record<string, unknown>;
  // Both a field inside `fields` and one of the same name beside it are shown.
  const inner = top.fields && typeof top.fields === 'object' && !Array.isArray(top.fields) ? Object.entries(top.fields as Record<string, unknown>) : null;
  const src = inner ? [...inner, ...Object.entries(top).filter(([k]) => k !== 'fields')] : Object.entries(top);
  const show = (v: unknown): string => {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(show).join(', ');
    const o = v as Record<string, unknown>, keys = Object.keys(o);
    if (o.type === 'doc' && Array.isArray(o.content)) return adfText(o as Adf);
    // {"name": "High"} reads as High; with anything beside it, all of it is shown.
    if (keys.length === 1 && ['name', 'value', 'displayName', 'key', 'id'].includes(keys[0]!) && typeof o[keys[0]!] === 'string') return o[keys[0]!] as string;
    return JSON.stringify(v);
  };
  const out = src.map(([name, v]) => ({ name, value: show(v) }));
  return out.length ? out : null;
}

interface Md { type: string; value?: string; url?: string; title?: string | null; alt?: string | null; label?: string | null; identifier?: string; meta?: string | null; children?: Md[] }
const words = (value: string): Md => ({ type: 'text', value });
const wordsOf = (n: Md): string => n.value ?? (n.children ?? []).map(wordsOf).join('');

/**
 * For the Markdown of a text that goes out: what its formatting hides is part of what you see. HTML (a comment above
 * all) as it is written, the address of every link whose words are not that address, the line that defines one, and
 * what stands behind a code block's language.
 */
export const remarkWhole = () => (tree: Md) => {
  const defs = new Map<string, Md>();
  const collect = (n: Md) => { if (n.type === 'definition' && n.identifier && !defs.has(n.identifier)) defs.set(n.identifier, n); n.children?.forEach(collect); };
  collect(tree);
  const where = (url: string, title?: string | null) => words(` (${url}${title ? ` "${title}"` : ''})`);
  const one = (from: Md): Md[] => {
    // A link by name is the link it stands for: the line that defines it is shown as text below, so it defines nothing here.
    const d = /^(link|image)Reference$/.test(from.type) ? defs.get(from.identifier ?? '') : undefined;
    const n: Md = d ? { ...from, type: from.type.replace('Reference', ''), url: d.url, title: d.title } : from;
    if (n.type === 'html') return [{ type: 'inlineCode', value: n.value ?? '' }];
    if (n.type === 'definition') return [{ type: 'paragraph', children: [words(`[${n.label ?? n.identifier}]: ${n.url}${n.title ? ` "${n.title}"` : ''}`)] }];
    const kids = n.children?.flatMap(one);
    const made = kids ? { ...n, children: kids } : n;
    if (n.type === 'link' && n.url !== undefined) {
      const said = wordsOf(n);
      return said === n.url && !n.title || n.url === `mailto:${said}` || n.url === `http://${said}` ? [made] : [made, where(n.url, n.title)];
    }
    if (n.type === 'image' && n.title) return [made, words(` "${n.title}"`)];
    if (n.type === 'code' && n.meta) return [{ type: 'paragraph', children: [{ type: 'inlineCode', value: n.meta }] }, made];
    return [made];
  };
  tree.children = tree.children?.flatMap((n) => one(n).map((x) => (x.type === 'inlineCode' ? { type: 'paragraph', children: [x] } : x)));
};
