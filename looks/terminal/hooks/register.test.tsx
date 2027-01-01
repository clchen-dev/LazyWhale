import { expect, test } from 'claude-code/testing'
const base = { plugin: 'lazywhale-look', surface: 'terminal' } as const
test('your words get the block, others stay', async ($, on) => {
  on('ui.render', ($, e) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  const mine = await $.ui.mount({ ...base, component: 'UserMessage', props: { text: '你好\nhello', origin: { kind: 'composer' }, isExpanded: false } } as never)
  expect((await mine.find({ type: 'Text', text: /hello/ }))?.text).toBe('你好\nhello')
  await mine.unmount()
  const note = await $.ui.mount({ ...base, component: 'UserMessage', props: { text: 'x', origin: { kind: 'task-notification' }, isExpanded: false } } as never)
  expect((await note.find({ type: 'Text' }))?.text).toBe('engine')
  await note.unmount()
  const a = await $.ui.mount({ ...base, component: 'AssistantMessage', props: { text: '**hi**', isFirstOfReply: true } } as never)
  expect((await a.find({ type: 'Markdown' }))?.type).toBe('Markdown')
  await a.unmount()
})
import { partsOf, cells, plain } from './tables'
test('tables', async ($) => {
  const t = '前面\n\n| 测试 | `a` |\n|---|:-:|\n| **x** y | 1 |\n\n后面'
  expect(partsOf(t, 80)).toEqual([{ text: '前面' }, { table: { head: ['测试', '`a`'], rows: [['**x** y', '1']], widths: [4, 1] } }, { text: '后面' }])
  expect(partsOf(t, 9)).toEqual([{ text: t }])
  const code = '```\n| a | b |\n|---|---|\n| 1 | 2 |\n```'
  expect(partsOf(code, 80)).toEqual([{ text: code }])
  const link = '| a |\n|---|\n| [x](https://e.com) |'
  expect(partsOf(link, 80)).toEqual([{ text: link }])
  expect(cells('秒 a✅')).toBe(6); expect(plain('`a_b` c')).toBe('a_b c'); expect(plain('a_b')).toBe(null)
  const a = await $.ui.mount({ ...base, viewport: { columns: 80, rows: 40 }, component: 'AssistantMessage', props: { text: t, isFirstOfReply: true } } as never)
  expect((await a.find({ type: 'Text', text: /测试/ }))?.text).toMatch(/测试/)
  await a.unmount()
})
