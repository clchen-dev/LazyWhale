// A message with pictures reads in the agent's terminal as `[Image: <a long path>]`, a line each. Over those lines, and the
// empty one on either side, this lays the pictures themselves, small; a click enlarges one. What the terminal holds stays as it is.
import { useEffect, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import { withBase } from '../lib/base';
import { IMAGE_IN_LINE } from './Attach';
import { Thumb } from './Pictures';

interface Spot { key: string; urls: string[]; top: number; left: number; width: number; height: number; back: string }
/** So many rows make a picture one can tell from another, where the lines around are empty. */
const ROWS = 3;

/** The groups of lines on the screen that name pictures. A path longer than the terminal is wide goes on in the next line. */
function spots(term: Terminal): Spot[] {
  const screen = term.element?.querySelector('.xterm-screen');
  if (!screen || !(screen instanceof HTMLElement)) return [];
  const buf = term.buffer.active, cw = screen.offsetWidth / term.cols, ch = screen.offsetHeight / term.rows;
  const rows = Array.from({ length: term.rows }, (_, y) => buf.getLine(buf.viewportY + y)?.translateToString(false) ?? '');
  const found: { from: number; to: number; col: number; url: string }[] = [];
  for (let y = 0; y < rows.length; y++) {
    const first = rows[y]!.indexOf('[Image: ');
    if (first < 0) continue;
    // The program breaks a long line itself and indents what follows, so the pieces are put together without their blanks.
    let text = rows[y]!.slice(first).trimEnd(), to = y;
    while (!text.includes(']') && to - y < 5 && rows[to + 1]?.trim()) text += rows[++to]!.trim();
    for (const m of text.matchAll(IMAGE_IN_LINE)) found.push({ from: y, to, col: first, url: withBase(`api/uploads/${m[1]}/${m[2]}`) });
    y = to;
  }
  const groups: (typeof found)[] = [];
  for (const f of found) { const g = groups.at(-1), last = g?.at(-1); if (last && f.from <= last.to + 1) g!.push(f); else groups.push([f]); }
  return groups.map((g) => {
    let from = g[0]!.from, to = g.at(-1)!.to;
    const col = Math.min(...g.map((f) => f.col));
    const empty = (y: number) => y >= 0 && y < rows.length && !rows[y]!.trim();
    if (to - from + 1 < ROWS && empty(to + 1)) to++;
    if (to - from + 1 < ROWS && empty(from - 1)) from--;
    const cell = buf.getLine(buf.viewportY + g[0]!.from)?.getCell(col);
    const back = cell?.isBgRGB() ? `#${cell.getBgColor().toString(16).padStart(6, '0')}` : 'var(--term-back)';
    return { key: `${g[0]!.url}:${from}`, urls: g.map((f) => f.url), top: from * ch, left: col * cw, width: screen.offsetWidth - col * cw, height: (to - from + 1) * ch, back };
  });
}

export function TermPictures({ term, back }: { term: Terminal; /** The terminal's own background. */ back?: string }) {
  const [list, setList] = useState<Spot[]>([]);
  const [off, setOff] = useState({ x: 0, y: 0 });
  useEffect(() => {
    let wait = 0, was = '';
    const look = () => {
      wait = 0;
      const now = spots(term), s = JSON.stringify(now);
      if (s === was) return;
      was = s;
      const screen = term.element?.querySelector('.xterm-screen'), frame = term.element?.closest('[data-conn]');
      if (screen && frame) { const a = screen.getBoundingClientRect(), b = frame.getBoundingClientRect(); setOff({ x: a.left - b.left, y: a.top - b.top }); }
      setList(now);
    };
    // A working agent redraws many times a second: once a frame is enough.
    const soon = () => { wait ||= requestAnimationFrame(look); };
    const on = [term.onRender(soon), term.onResize(soon)];
    soon();
    return () => { cancelAnimationFrame(wait); on.forEach((d) => d.dispose()); };
  }, [term]);
  return <>{list.map((s) => (
    <div key={s.key} className="term-pics" style={{ top: off.y + s.top, left: off.x + s.left, width: s.width, height: s.height, background: s.back, ['--term-back' as string]: back ?? 'transparent' }}>
      {s.urls.map((_, i) => <Thumb key={i} urls={s.urls} i={i} />)}
    </div>
  ))}</>;
}
