/*
 * The page grows with its window. Stylesheets are written in px as they look on a 13-inch screen; toRem() turns those
 * lengths into rem when they are built (app/web/vite.config.ts) or served (app/server/src/themes.ts), and the root font size in
 * app/web/src/styles.css, which follows the window's width and height, scales them all: 16px is a scale of 1.
 * Kept in px: hairlines (1px and less), the conditions of @media and @container, comments, strings and url().
 */
export const ROOT = 16;
export const toRem = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|url\([^)]*\)|@(?:media|container|supports|import)[^{;]*|(?<![\w.#-])(-?)(\d*\.?\d+)px\b/g,
    (all, minus: string | undefined, n: string | undefined) => (n === undefined || Number(n) <= 1 ? all : `${minus}${Number((Number(n) / ROOT).toFixed(5))}rem`));
