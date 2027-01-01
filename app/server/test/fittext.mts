/*
 * How tall a text box is (app/web/src/lib/fitText.ts), with a stand-in for the browser's box:
 * 1. Lines that wrap make it taller, also with no Shift+Enter in the text (it stayed one line high, its upper lines cut
 *    off under the attached images).
 * 2. Never under its rows; from MOST_LINES on, or 40% of a low window, it scrolls.
 *
 *   scripts/test.sh fittext
 */
import assert from 'node:assert/strict';
import { fitText, MOST_LINES } from '../../web/src/lib/fitText.ts';

const LINE = 22, PAD = 14;
const g = globalThis as unknown as { window: { innerHeight: number }; getComputedStyle: () => object };
g.getComputedStyle = () => ({ lineHeight: `${LINE}px`, fontSize: '14.5px', paddingTop: '7px', paddingBottom: '7px' });
/** A box whose text takes `lines` lines on the screen, in a window `high` pixels high. */
function box(lines: number, { rows = 1, edge = 0, high = 900 } = {}) {
  g.window = { innerHeight: high };
  const cls = new Set<string>(), style = { height: '999px', overflowY: 'auto' };
  const own = () => (style.height === 'auto' || style.height === '' ? rows * LINE + PAD : parseFloat(style.height) - edge);
  const el = { rows, style, value: lines ? 'x' : '', get clientHeight() { return own(); }, get offsetHeight() { return own() + edge; }, get scrollHeight() { return Math.max(own(), lines * LINE + PAD); },
    classList: { remove: (c: string) => cls.delete(c), toggle: (c: string, on: boolean) => { if (on) cls.add(c); else cls.delete(c); } } };
  fitText(el as unknown as HTMLTextAreaElement);
  return { height: style.height, scrolls: style.overflowY === 'auto', long: cls.has('long') };
}
const tall = (n: number, edge = 0) => `${n * LINE + PAD + edge}px`;

assert.deepEqual(box(1), { height: tall(1), scrolls: false, long: false });
assert.deepEqual(box(3), { height: tall(3), scrolls: false, long: false }, 'three wrapped lines: three lines high, whatever it was before');
assert.deepEqual(box(3, { edge: 2 }), { height: tall(3, 2), scrolls: false, long: false }, 'its border counts');
assert.deepEqual(box(2, { rows: 3 }), { height: tall(3), scrolls: false, long: false }, 'never under its rows');
assert.deepEqual(box(0), { height: '', scrolls: false, long: false }, 'empty: its rows, whatever the hint');
console.log('ok  it is as tall as its text, wrapped lines too');
assert.deepEqual(box(MOST_LINES), { height: tall(MOST_LINES), scrolls: false, long: false });
assert.deepEqual(box(40), { height: tall(MOST_LINES), scrolls: true, long: true });
assert.deepEqual(box(40, { high: 330 }), { height: tall(6), scrolls: true, long: true }, 'a low window: 40% of it');
assert.deepEqual(box(40, { high: 100, rows: 3 }), { height: tall(3), scrolls: true, long: true });
console.log('ok  a very long text scrolls');
