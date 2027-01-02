/* The page grows with its window (app/shared/src/size.ts): px become rem, what must stay px stays. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { toRem } from '../../shared/src/size.ts';

assert.equal(toRem('a { font-size: 13px; margin: -8px .5px 1px; }'), 'a { font-size: 0.8125rem; margin: -0.5rem .5px 1px; }');
assert.equal(toRem('b { width: calc(100vw - 32px); --r: 12px; }'), 'b { width: calc(100vw - 2rem); --r: 0.75rem; }');
for (const same of ['@media (min-width: 761px) {', '/* 28px */', 'c { content: "16px"; }', "d { background: url(a-16px.png); }"]) assert.equal(toRem(same), same);
const css = readFileSync(resolve(import.meta.dirname, '../src/styles.css'), 'utf8');
assert.match(css, /html \{ font-size: clamp\(1rem, min\(\.8rem \+ \.22222vw, 1\.95122vh\), 1\.25rem\); \}/);
const scale = (w: number, h: number) => Math.min(Math.max(1, Math.min(.8 + .0022222 * w / 16, .0195122 * h / 16)), 1.25);
for (const [w, h] of [[390, 844], [1280, 820], [1440, 900]]) assert.ok(Math.abs(scale(w!, h!) - 1) < .001, `${w}x${h} stays as it is`);
assert.ok(scale(1920, 1080) > 1.05 && scale(2548, 1364) > 1.14 && scale(2548, 1364) < 1.17 && scale(5000, 3000) === 1.25);
const { css: theme } = await import('../../server/src/themes.ts');
assert.ok(!/:[^;{}]*\b(?!1px)\d{2,}px/.test(theme().replace(/\/\*[\s\S]*?\*\/|@media[^{]*/g, '')), 'the UI style scales too');
console.log('ok pagesize');
process.exit(0);
