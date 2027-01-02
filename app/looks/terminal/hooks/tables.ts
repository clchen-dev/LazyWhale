// Finds the tables in an answer, so register.tsx can draw them with a thin gray grid and an orange header. A table with
// anything but plain words, **bold** and `code` in it, or one too wide for the terminal, is left to Claude Code, which
// knows how to wrap it.

export interface Table { head: string[]; rows: string[][]; widths: number[] }
export type Part = { text: string } | { table: Table }

/** The words as they show: without the marks of bold and code. Null when the cell holds more than those. */
export function plain(cell: string): string | null {
  const bare = cell.replace(/`([^`]+)`/g, (_, c: string) => '\u0001'.repeat(cells(c)))
  const words = bare.replace(/\*\*([^*]+)\*\*/g, '$1')
  return /[*`[\]<>~\\_]|https?:|&\w+;/.test(words) ? null : cell.replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1')
}

/** How many columns a text takes: a Chinese character or an emoji two, a joining mark none. */
export function cells(text: string): number {
  let n = 0
  for (const ch of text) {
    if (/\p{M}|\u200d|\ufe0f/u.test(ch)) continue
    n += /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|[\u{20000}-\u{3fffd}]/u.test(ch) ? 2 : 1
  }
  return n
}

const split = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const isRow = (line: string | undefined): line is string => line !== undefined && /^\s{0,3}\|.*\|\s*$/.test(line) && !line.includes('\\|')
const isRule = (line: string | undefined) => isRow(line) && split(line).every(c => /^:?-+:?$/.test(c))

/** The answer cut at its tables. `room`: how many columns a table may take. */
export function partsOf(text: string, room: number): Part[] {
  const parts: Part[] = [], lines = text.split('\n')
  let words: string[] = [], fence = ''
  const flush = () => { const t = words.join('\n').replace(/^\n+|\s+$/g, ''); if (t) parts.push({ text: t }); words = [] }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!, mark = /^\s*(```+|~~~+)/.exec(line)?.[1]
    if (mark && (!fence || mark.startsWith(fence))) fence = fence ? '' : mark
    if (fence || mark || !isRow(line) || !isRule(lines[i + 1])) { words.push(line); continue }
    let end = i + 2
    while (isRow(lines[end])) end++
    const table = tableOf(lines.slice(i, end), room)
    if (table) { flush(); parts.push({ table }) } else words.push(...lines.slice(i, end))
    i = end - 1
  }
  flush()
  return parts
}

function tableOf(lines: string[], room: number): Table | null {
  const head = split(lines[0]!), rows = lines.slice(2).map(split)
  if (!rows.length || split(lines[1]!).length !== head.length || rows.some(r => r.length !== head.length)) return null
  const widths = head.map(() => 0)
  for (const row of [head, ...rows]) for (const [i, cell] of row.entries()) {
    const shown = plain(cell)
    if (shown === null) return null
    widths[i] = Math.max(widths[i]!, cells(shown))
  }
  return widths.reduce((a, w) => a + w + 3, 1) <= room ? { head, rows, widths } : null
}
