// Stands in for Microsoft's Playwright MCP in app/server/test/sessions/localtools.mts: a browser with one tab, whose pages are a JSON
// file (PAGES: address → {snapshot, frames?, passwords?, goes?, modal?, els?}), read at each call. It answers in the real
// program's form (seen in 0.0.88). CALLS: a file each call is added to, with the program's arguments at its start.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const at = process.env.LAZYWHALE_TEST_CHROME;
const pages = () => JSON.parse(readFileSync(join(at, 'pages.json'), 'utf8'));
const log = (o) => appendFileSync(join(at, 'calls.txt'), `${JSON.stringify(o)}\n`);
log({ start: process.argv.slice(2), token: process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN });
const tool = (name, fields, required = []) => ({ name, description: `${name}. And more.`, inputSchema: { type: 'object', properties: Object.fromEntries(fields.map((f) => [f, {}])), required, additionalProperties: false } });
const TOOLS = [
  tool('browser_navigate', ['url'], ['url']), tool('browser_navigate_back', []), tool('browser_snapshot', ['target', 'filename', 'depth']), tool('browser_take_screenshot', ['element', 'target', 'type', 'filename', 'fullPage', 'scale'], ['scale']),
  tool('browser_tabs', ['action', 'index', 'url', 'isolatedContext'], ['action']), tool('browser_click', ['element', 'target', 'doubleClick', 'button', 'modifiers'], ['target']), tool('browser_type', ['element', 'target', 'text', 'submit', 'slowly'], ['target', 'text']),
  tool('browser_fill_form', ['fields'], ['fields']), tool('browser_press_key', ['key'], ['key']), tool('browser_handle_dialog', ['accept', 'promptText'], ['accept']), tool('browser_file_upload', ['paths']), tool('browser_close', []),
  tool('browser_evaluate', ['function']), tool('browser_run_code_unsafe', ['code']), tool('browser_network_requests', ['filename']),
];
let url = 'about:blank';
const go = (to) => { url = to; for (let i = 0; i < 5 && pages()[url]?.goes; i++) url = pages()[url].goes; };
const s = new Server({ name: 'fake', version: '1' }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
s.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: a = {} } }) => {
  log({ name, a });
  const p = pages()[url] ?? { snapshot: '' }, text = (t, isError) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });
  if (process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN?.startsWith('wrong')) return text('### Error\nError: Playwright extension did not connect within 30s', true);
  if (p.modal && !['browser_tabs', 'browser_handle_dialog', 'browser_file_upload'].includes(name)) return text(`### Error\nError: Tool "${name}" does not handle the modal state.\n### Modal state\n- ${p.modal}`, true);
  switch (name) {
    case 'browser_navigate': go(a.url); return text(`### Page\n- Page URL: ${url}\n### Events\n- New console entries: out/console.log#L1`);
    case 'browser_snapshot': return text(`### Page\n- Page URL: ${url}\n### Snapshot r1\n\`\`\`yaml\n${p.snapshot}\n\`\`\``);
    case 'browser_tabs': return text(`### Result\n- 0: (current) [](${url})${p.modal ? `\n### Modal state\n- ${p.modal}` : ''}`);
    case 'browser_take_screenshot': return { content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] };
    case 'browser_run_code_unsafe': {
      const refs = JSON.parse(/for \(const r of (\[.*?\])\) try/.exec(a.code)[1]);
      return text(`### Result\n${JSON.stringify({ top: url, frames: [url, ...(p.frames ?? [])], passwords: p.passwords ?? [], els: refs.map((r) => (p.snapshot.includes(`[ref=${r}]`) ? { at: p.els?.[r]?.at ?? url, pw: !!p.els?.[r]?.pw } : null)) })}`);
    }
    case 'browser_click': if (p.links?.[a.target]) go(p.links[a.target]); return text('');
    default: return text('');
  }
});
await s.connect(new StdioServerTransport());
