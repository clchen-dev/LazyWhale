# UI styles

A UI style sets how the whole page and its terminal look, in light and in dark (**Settings → General → UI style**).

LazyWhale comes with one, **LazyWhale** (id `lazywhale`, in `app/themes/lazywhale/`): the system font and blue, a floating
sidebar with colored icons, solid blue for what is open, borderless grey groups, like System Settings on a Mac. Its
`theme.json` lists every token with its value, so it is the reference; its `theme.css` holds what tokens cannot say.

Adding a style needs no code change. A style is a folder; LazyWhale finds it, checks it and offers it.

## Add your own

1. Make a folder in your themes folder, `~/.local/state/lazywhale/themes/` (or the folder set as `ui.themesDir` in your
   general settings file, `~/.config/lazywhale/lazywhale.json`; docs/CONFIG.md), with a `theme.json` like the one below. Settings → General
   shows the exact path.
2. Set `id` in `theme.json` to the folder's name: lowercase letters, digits and dashes.
3. Change `name`, `description` and the tokens you want. Keep `"extends": "lazywhale"` to start from
   LazyWhale's own style and change only what differs.
4. Reload the page. The style shows up in Settings; pick it. If it cannot be used, its card says why.

A style of yours with the id `lazywhale` replaces the built-in one.

## theme.json

```json
{
  "schema": "lazywhale.ui-theme",
  "version": 1,
  "id": "ocean",
  "name": "Ocean",
  "description": "LazyWhale with a sea-blue accent.",
  "extends": "lazywhale",
  "tokens": {
    "all":   { "--r-card": "14px" },
    "light": { "--work": "#0369a1", "--work-bg": "#e0f2fe" },
    "dark":  { "--work": "#7dd3fc", "--work-bg": "#0c2a3d" }
  },
  "terminal": {
    "light": { "background": "#ffffff", "foreground": "#1d1d1f", "blue": "#0369a1" },
    "dark":  { "background": "#1e1e1e", "blue": "#7dd3fc" },
    "minimumContrastRatio": 3
  }
}
```

| Field | Meaning |
|-------|---------|
| `schema`, `version` | Always `"lazywhale.ui-theme"` and `1`. |
| `id` | Lowercase letters, digits, dashes. Defaults to the folder name. |
| `name`, `description` | Shown on the card in Settings. |
| `extends` | Another style's id. Its tokens, terminal colors and `theme.css` come first; yours go on top. Chains are fine, loops are not. |
| `tokens.all` | Tokens for both light and dark. |
| `tokens.light`, `tokens.dark` | Tokens for one mode; they win over `all`. |
| `terminal.light`, `terminal.dark` | The terminal's colors in xterm's names: `background`, `foreground`, `cursor`, `cursorAccent`, `selectionBackground`, `selectionForeground`, `black` … `white`, `brightBlack` … `brightWhite`. Colors only (`#rrggbb`, `rgb()`). Used when Settings → Terminal is "Follow the UI style". |
| `terminal.minimumContrastRatio` | 1 to 21. Text too close to the background is lifted to this contrast (3 keeps Claude Code's dim text readable on a light background). |
| `css` | A CSS file in the same folder. Defaults to `theme.css` when there is one. |

## Tokens

Tokens are the CSS custom properties of `app/web/src/styles.css`. `app/themes/lazywhale/theme.json` lists all of them with
their values. The main groups:

| Group | Tokens |
|-------|--------|
| Surfaces | `--bg` (page), `--panel` (cards, inputs), `--panel2` (quiet boxes), `--line`, `--line2` (borders), `--code`, `--hover`, `--sel` |
| Text | `--fg`, `--soft`, `--dim`, `--muted` |
| Meaning | `--you*` (amber: waits on you), `--work*` (blue: Claude working, links), `--ok*` (green), `--bad*` (red), `--off*` (grey); each with a `-bg` tint, some with `-line` and `-ink`; `--on-work` is text on a `--work` fill (the picked calendar day), so it stays readable in dark mode |
| Link chips | `--l-pr`, `--l-ticket`, `--l-slack`, `--l-doc`, `--l-page`, `--l-link` |
| Tags | `--tag-bg-l`, `--tag-fg-l`, `--tag-line-l` (the lightness of a tag's own hue) |
| Shape | `--r-card`, `--r-box`, `--r-ctl` (buttons, inputs), `--r-chip`, `--r-tag`; `--shadow-card`, `--shadow-pop`, `--shadow-modal` |
| Section heads | `--head-size`, `--head-weight`, `--head-case` (`none` or `uppercase`), `--head-track` (letter spacing), `--head-color` |
| Board | `--board-bg`, `--row-bg`, `--row-line`, `--row-accent-w` (the colored left edge; `0px` for none), `--row-gap` |
| Terminal pane | `--term` (behind the terminal), `--term-line` |
| Fonts | `--sans`, `--mono` |

A value may refer to another token: `"--board-bg": "var(--bg)"`. Values are plain CSS values; LazyWhale refuses one with
`;`, `{`, `}`, `<`, `>` or a comment, so a value cannot add rules.

## theme.css

For what a token cannot say. It is plain CSS, loaded after the page's own, so a rule with the same selector wins.

- Take colors from tokens (`var(--work)`), so the rule works in light and dark without a second copy.
- For one mode only: `:root[data-mode="dark"] .trow { … }`.
- `app/themes/lazywhale/theme.css` is the example.
- At most 200 kB.

## How it is applied

The page sets `data-mode="light"` or `"dark"` on `<html>` before it paints (from Settings → General → Light or dark).
The server turns the chosen style into one stylesheet: its tokens under `:root[data-mode="light"]` and
`:root[data-mode="dark"]`, then each `theme.css` in `extends` order. It links that stylesheet into the page after the
page's own CSS, at `/api/ui/theme.css`. To see what your style produces:

```bash
curl -s 'http://localhost:8860/api/ui/theme.css?id=ocean'
```

If the chosen style cannot be used, LazyWhale falls back to its own; if that is missing too, the page's own CSS (the same
colors, without the rules of its `theme.css`) stays.

## When you change the page's CSS

`app/themes/lazywhale/theme.json` must keep the exact values of `app/web/src/styles.css`, because it is the built-in look.
`app/server/test/system/themes.mts` compares them and fails when they drift, when the two dark blocks of `styles.css` differ, or
when a token is defined but no rule reads it. A new token goes in both places, and in this file's table. A new rule
takes its corners and shadows from the Shape tokens (`var(--r-box)`, `var(--shadow-pop)`), not a number, so a style
can change them; only circles (`50%`) and hairline bars stay literal.

## Sizes follow the window

Write lengths in px, as they look on a 13-inch screen. LazyWhale turns them into rem (`app/shared/src/size.ts`), for the page's own CSS when it is built and for a style when it is served, and the root font size in `app/web/src/styles.css` follows the window: unchanged up to 1440px wide, then growing by a fifth of what the window does, as far as its height allows, at most 1.25 times. Hairlines (1px) and `@media` conditions stay in px. The terminal's text grows by the same scale.
