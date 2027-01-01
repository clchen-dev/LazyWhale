// The look of a LazyWhale session's terminal, after OpenCode's (the user, 2026-12-31): what you said stands in a gray
// block with a blue bar at its left, an answer has no bullet before it, and its tables have a thin gray grid. Only the drawing changes: the conversation
// itself, tool rows, questions, the spinner and the input box stay Claude Code's own (LazyWhale reads the last two off
// the screen, app/server/src/tmux.ts). A hook that fails draws nothing of its own, and Claude Code's drawing shows.
import type { Register } from 'claude-code'
import { cells, partsOf, plain, type Table } from './tables'

// Five little-used places of the 256-color palette, so the page's terminal can give them its own light or dark shade
// (app/web/src/lib/termTheme.ts, BLOCK). In another terminal they are a pale lavender, a blue, a near-black, a gray and an orange.
const BLOCK = 'ansi256(189)'
const BAR = 'ansi256(62)'
const WORDS = 'ansi256(17)'
const GRID = 'ansi256(188)'
const HEAD = 'ansi256(172)'

/** Your own words, wherever you typed them; not a notice, another agent's message or a scheduled prompt. */
const YOURS = new Set(['composer', 'bridge', 'unclassified'])
/** Longer than this, Claude Code folds the message itself. */
const LONG = 4000

/** A cell's words, piece by piece, with which are bold and which are code. */
const styled = (cell: string) => cell.split(/(`[^`]+`|\*\*[^*]+\*\*)/).filter(Boolean)
  .map(s => (s.startsWith('`') ? { text: s.slice(1, -1), code: true, bold: false } : s.startsWith('**') ? { text: s.slice(2, -2), code: false, bold: true } : { text: s, code: false, bold: false }))

export const register: Register = on => {
  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    const { text, origin, task, from } = e.props
    if (e.surface !== 'terminal' || task || from || !YOURS.has(origin.kind) || !text.trim() || text.length > LONG) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" width="100%" marginTop={1} backgroundColor={BLOCK}>
        <Box position="absolute" top={0} bottom={0} left={0} width={1} overflow="hidden">
          <Text color={BAR}>{Array.from({ length: 200 }, () => '▎').join('\n')}</Text>
        </Box>
        <Box paddingLeft={2} paddingRight={2} paddingY={1} flexGrow={1}>
          <Text color={WORDS}>{text}</Text>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AssistantMessage' }, ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isSummary || !e.props.text.trim()) return next(e)
    const { Box, Text, Markdown } = $.ui.resolve(e)
    const line = ({ widths }: Table, left: string, mid: string, right: string) => left + widths.map(w => '─'.repeat(w + 2)).join(mid) + right
    const row = (t: Table, cols: string[], head = false) => (
      <Text>
        <Text color={GRID}>│</Text>
        {cols.map((c, i) => [
          ' ', ...(head ? [<Text bold color={HEAD}>{plain(c) ?? c}</Text>] : styled(c).map(s => (s.code ? <Text color="permission">{s.text}</Text> : <Text bold={s.bold}>{s.text}</Text>))),
          ' '.repeat(t.widths[i]! - cells(plain(c) ?? c) + 1), <Text color={GRID}>│</Text>,
        ])}
      </Text>
    )
    const grid = (t: Table) => (
      <Box flexDirection="column">
        <Text color={GRID}>{line(t, '┌', '┬', '┐')}</Text>
        {row(t, t.head, true)}
        {t.rows.flatMap(r => [<Text color={GRID}>{line(t, '├', '┼', '┤')}</Text>, row(t, r)])}
        <Text color={GRID}>{line(t, '└', '┴', '┘')}</Text>
      </Box>
    )
    // Without the terminal's width, no table of our own: it might not fit.
    const parts = partsOf(e.props.text, (e.viewport?.columns ?? 0) - 4)
    return (
      <Box marginTop={1} paddingLeft={2} flexDirection="column" gap={1}>
        {parts.map(p => ('table' in p ? grid(p.table) : <Markdown text={p.text} />))}
      </Box>
    )
  })
}
