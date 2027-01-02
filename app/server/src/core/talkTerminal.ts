import type { ServerEvent, SessionMessage } from '@ws/shared';
import { subscribe } from '../bus.ts';
import { tr } from '../i18n.ts';
import { messagesOf, titleOf } from './executors.ts';

/*
 * The conversation with an agent as a terminal: what was said and done runs up the screen, and the last lines hold what
 * it does now and a line to write on. It is for an agent whose own program cannot be attached to while it works for
 * LazyWhale (one that speaks over its standard input has no screen). What is typed goes the way of the page's chat.
 */

/** What the page's terminal is connected to: a program's screen, or this one. */
export interface Screen { write(data: string): void; resize(cols: number, rows: number): void; kill(): void }
export interface TalkOptions {
  session: string; executor: string; cols: number; rows: number;
  out: (data: string) => void;
  send: (text: string) => Promise<unknown>;
  stop: () => Promise<unknown>;
  /** What the session does now: a line of words while it works, null when it waits for you. */
  doing: () => string | null;
}

const KEPT = 200, ESC = '\x1b';
const dim = (s: string) => `${ESC}[2m${s}${ESC}[22m`, bold = (s: string) => `${ESC}[1m${s}${ESC}[22m`;
const color = (n: number, s: string) => `${ESC}[${n}m${s}${ESC}[39m`;

/** Text from an agent or a command can hold control characters that move the cursor, retitle the window or hide words: only line breaks stay. */
export const printable = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, '');

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const NONE = /[\p{M}\p{Cf}]/u;
/** Columns a text takes on the page's terminal, which counts each character by itself. */
export const widthOf = (s: string) => { let n = 0; for (const c of s) n += NONE.test(c) ? 0 : WIDE.test(c) ? 2 : 1; return n; };
function cut(s: string, cols: number) {
  if (widthOf(s) <= cols) return s;
  let out = '', n = 1;
  for (const c of s) { n += widthOf(c); if (n > cols) break; out += c; }
  return `${out}…`;
}
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const split = (s: string) => [...letters.segment(s)].map((x) => x.segment);

/** An answer is Markdown: its headings, strong words and code are drawn, the rest stays as it is. */
function drawn(text: string): string {
  let code = false;
  return printable(text).split('\n').map((l) => {
    if (/^\s*(```|~~~)/.test(l)) { code = !code; return dim(l); }
    if (code) return color(36, l);
    if (/^#{1,6}\s/.test(l)) return bold(l.replace(/^#+\s+/, ''));
    return l.replace(/\*\*([^*\n]+)\*\*/g, (_, x: string) => bold(x)).replace(/`([^`\n]+)`/g, (_, x: string) => color(36, x));
  }).join('\n');
}

export function talkTerminal(o: TalkOptions): Screen {
  let { cols, rows } = o, last = -1, over = false, doing = o.doing(), again: NodeJS.Timeout | undefined;
  /** Rows from the first of the lines at the bottom down to the cursor. */
  let down = 0;
  /** What is being written, a letter each, and where in it. */
  let line: string[] = [], at = 0;
  const sent: string[] = [];
  let back = 0, kept: string[] = [];

  const textOf = (m: SessionMessage): string => {
    if (m.role === 'user') return `\n${bold(color(36, '›'))} ${bold(printable(m.text.trim())).replace(/\n/g, '\n  ')}\n`;
    if (m.role === 'assistant') return `\n${drawn(m.text.trim())}\n`;
    // A held step waits under Waiting, not here: like the page's chat, this only says that it was asked for.
    const held = /(?:held|still waiting) as (A-\d+)(?: \(([\s\S]*?)\) for )?/.exec(m.text);
    if (m.role !== 'tool' && held) return dim(`  · ${cut(printable(tr('steps.askedFor', { n: held[2] ?? '', id: held[1]!, hasN: !!held[2] })).replace(/\n/g, ' '), Math.max(8, cols - 5))}\n`);
    // A step, or a notice: the first line says it, the page's chat holds the rest.
    const words = printable(m.what ?? m.text).trim().split('\n');
    const first = cut(words[0] ?? '', Math.max(8, cols - 5));
    return m.role === 'tool' ? dim(`  · ${first}${words.length > 1 && !first.endsWith('…') ? ' …' : ''}\n`) : color(33, `  ! ${first}\n`);
  };

  /** The line to write on, folded to the width, and where the cursor stands in it. */
  function prompt(room: number): { lines: string[]; x: number; y: number } {
    const wide = Math.max(6, cols - 3), lines = [''];
    let n = 0, x = 0, y = 0;
    line.forEach((c, i) => {
      const w = c === '\n' ? 0 : widthOf(c);
      if (c !== '\n' && n + w > wide) { lines.push(''); n = 0; }
      if (i === at) { x = n; y = lines.length - 1; }
      if (c === '\n') { lines.push(''); n = 0; } else { lines[lines.length - 1] += c; n += w; }
    });
    if (at >= line.length) { x = n; y = lines.length - 1; }
    // More than fits: the part around the cursor.
    const from = Math.max(0, Math.min(y - room + 1, lines.length - room));
    return { lines: lines.slice(from, from + room).map((l, i) => `${i + from === 0 ? color(36, '› ') : '  '}${l}`), x: x + 2, y: y - from };
  }
  const away = () => { const s = `\r${down ? `${ESC}[${down}A` : ''}${ESC}[J`; down = 0; return s; };
  function bottom(): string {
    const wide = Math.max(8, cols - 1);
    const above = ['', ...(doing === null ? [] : [color(33, cut(`◐ ${printable(doing).replace(/\n/g, ' ')}`, wide))]), dim('─'.repeat(wide))];
    const p = prompt(Math.max(1, Math.min(12, rows - above.length - 1)));
    const all = [...above, ...p.lines, dim(cut(tr(doing === null ? 'talkTerminal.keys' : 'talkTerminal.keysWorking'), wide))];
    let y = above.length + p.y;
    // A window of a few lines: the one to write on is what counts.
    while (all.length > Math.max(1, rows)) { if (y > 0) { all.shift(); y--; } else all.pop(); }
    down = y;
    const up = all.length - 1 - y;
    return `${all.join('\r\n')}\r${up ? `${ESC}[${up}A` : ''}${ESC}[${p.x}C`;
  }
  const show = (s: string) => { if (!over) o.out(s); };
  /** Puts text above the lines at the bottom, and those back below it. */
  const draw = (text = '') => show(`${ESC}[?25l${away()}${text.replace(/\n/g, '\r\n')}${bottom()}${ESC}[?25h`);
  function whole() {
    const all = messagesOf(o.session), from = Math.max(0, all.length - KEPT);
    last = all.at(-1)?.seq ?? last;
    down = 0;
    draw(`${ESC}[2J${ESC}[3J${ESC}[H${dim(titleOf(o.executor))}\n${from ? dim(`${tr('talkTerminal.earlier')}\n`) : ''}${all.slice(from).map(textOf).join('')}`);
  }
  const wholeSoon = () => { clearTimeout(again); again = setTimeout(whole, 60); };

  const off = subscribe((e: ServerEvent) => {
    if (e.type === 'session-message') {
      if (e.data.sessionId !== o.session || e.data.seq <= last) return;
      last = e.data.seq;
      draw(textOf(e.data));
    } else if (e.type === 'session-messages' && e.id === o.session) wholeSoon();
    const is = o.doing();
    if (is !== doing) { doing = is; draw(); }
  });
  const failed = (e: unknown) => draw(color(31, `  ! ${printable((e as Error).message)}\n`));

  const put = (s: string) => { const before = line.slice(0, at).join('') + s; line = split(before + line.slice(at).join('')); at = split(before).length; };
  const set = (l: string[]) => { line = l; at = l.length; };
  function enter() {
    const text = line.join('').trim();
    if (!text) return;
    set([]); back = 0; sent.push(text); draw();
    o.send(text).catch((e) => { if (!line.length) set(split(text)); failed(e); });
  }
  const stop = () => { if (doing !== null) o.stop().catch(failed); };
  const wordLeft = () => { let i = at; while (i && /\s/.test(line[i - 1]!)) i--; while (i && !/\s/.test(line[i - 1]!)) i--; return i; };
  const wordRight = () => { let i = at; while (i < line.length && /\s/.test(line[i]!)) i++; while (i < line.length && !/\s/.test(line[i]!)) i++; return i; };
  const drop = (from: number, to: number) => { line.splice(from, to - from); at = from; };
  /** Up and down: what was sent before. */
  function past(step: number) {
    const to = back + step;
    if (to < 0 || to > sent.length) return;
    if (!back) kept = line;
    back = to;
    set(to ? split(sent[sent.length - to]!) : kept);
  }
  const KEYS: Record<string, () => void> = {
    '\r': enter, '\n': () => put('\n'), '\x7f': () => { if (at) drop(at - 1, at); }, '\b': () => { if (at) drop(at - 1, at); },
    '\x01': () => { at = 0; }, '\x05': () => { at = line.length; }, '\x15': () => drop(0, at), '\x0b': () => { line.length = at; }, '\x17': () => drop(wordLeft(), at),
    '\x03': () => { if (line.length) set([]); else stop(); }, '\x0c': whole, [ESC]: stop,
    [`${ESC}[D`]: () => { at = Math.max(0, at - 1); }, [`${ESC}[C`]: () => { at = Math.min(line.length, at + 1); }, [`${ESC}[A`]: () => past(1), [`${ESC}[B`]: () => past(-1),
    [`${ESC}[H`]: () => { at = 0; }, [`${ESC}[F`]: () => { at = line.length; }, [`${ESC}[3~`]: () => { if (at < line.length) line.splice(at, 1); },
    [`${ESC}b`]: () => { at = wordLeft(); }, [`${ESC}f`]: () => { at = wordRight(); }, [`${ESC}\x7f`]: () => drop(wordLeft(), at), [`${ESC}\r`]: () => put('\n'),
  };
  let pasting: string | null = null;
  function write(data: string) {
    for (let s = data; s;) {
      if (pasting !== null) {
        const all: string = pasting + s, end = all.indexOf(`${ESC}[201~`);
        if (end < 0) { pasting = all.slice(-1_000_000); break; }
        put(printable(all.slice(0, end))); pasting = null; s = all.slice(end + 6);
        continue;
      }
      if (s.startsWith(`${ESC}[200~`)) { pasting = ''; s = s.slice(6); continue; }
      const key = /^(?:\x1b(?:\[[0-?]*[ -/]*[@-~]|O[ -~]|[^[O])?|[\x00-\x1f\x7f])/.exec(s)?.[0];
      if (key) { (KEYS[key] ?? KEYS[key.replace(`${ESC}O`, `${ESC}[`)])?.(); s = s.slice(key.length); continue; }
      const text = /^[^\x00-\x1f\x7f]+/.exec(s)![0];
      put(printable(text)); s = s.slice(text.length);
    }
    draw();
  }

  show(`${ESC}[?2004h`);
  whole();
  return {
    write,
    resize(c, r) { if (c === cols && r === rows) return; cols = c; rows = r; wholeSoon(); },
    kill() { over = true; off(); clearTimeout(again); },
  };
}
