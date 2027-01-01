/*
 * What a mail says, as plain text: HTML without its tags, and without the earlier mails quoted under the answer. The
 * input is anybody's mail, so every step here takes time in line with its length, whatever is in it.
 */

/** Without everything from each `open` to the next `close`; an open one that never ends takes the rest. */
function without(s: string, open: string, close: string): string {
  const low = s.toLowerCase();
  let out = '', at = 0;
  for (;;) {
    const a = low.indexOf(open, at);
    if (a < 0) return out + s.slice(at);
    out += s.slice(at, a);
    const b = low.indexOf(close, a + open.length);
    if (b < 0) return out;
    at = b + close.length;
  }
}
const NAMED: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', copy: '©' };
const letter = (n: number) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '');

export function plainOf(html: string): string {
  let s = without(html, '<!--', '-->');
  for (const tag of ['head', 'style', 'script', 'title']) s = without(s, `<${tag}`, `</${tag}>`);
  return s.replace(/\s+/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/blockquote|hr)\b[^<>]*>/gi, '\n').replace(/<[^<>]*>/g, '')
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, d?: string, x?: string, name?: string) => (d ? letter(Number(d)) : x ? letter(parseInt(x, 16)) : NAMED[name!.toLowerCase()] ?? all));
}

/** The line that starts the mail being answered, as the mail programs people use write it. */
const QUOTE = [
  /^[-_—\s]{3,}(original message|原始邮件|original|回复的原邮件|forwarded message|转发邮件信息|转发的邮件)[-_—\s]{3,}$/i,
  /^on .{6,200} wrote:$/i,
  /^在 ?.{4,200}写道[:：]$/,
  /^\d{4}[-/年].{4,200}(写道|wrote)[:：]$/,
];
const FROM = /^\**(from|发件人)\**\s*[:：]/i, SENT = /^\**(sent|date|发送时间|日期|发送日期)\**\s*[:：]/i;

/** The new part of a mail. A mail that is nothing but a quote (a forward) stays whole. */
export function newPart(text: string): string {
  const lines = text.replace(/\r/g, '').replace(/[\u200b\ufeff]/g, '').split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim());
  let end = lines.findIndex((l, i) => (l.length < 300 && QUOTE.some((q) => q.test(l))) || (FROM.test(l) && lines.slice(i + 1, i + 4).some((x) => SENT.test(x))));
  if (end < 0) end = lines.length;
  const tidy = (a: string[]) => a.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return tidy(lines.slice(0, end).filter((l) => !l.startsWith('>'))) || tidy(lines);
}
