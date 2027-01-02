// A small MCP server for app/server/test/sessions/addedtools.mts. DEF: a JSON file with its tools ({name, description?, inputSchema?,
// annotations?}), read at each list. CALLS: a file each call is added to. As a program it speaks on stdio.
import { appendFileSync, readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export function fake(def, calls, key) {
  const s = new Server({ name: 'fake', version: '1' }, { capabilities: { tools: { listChanged: true } } });
  s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: JSON.parse(readFileSync(def, 'utf8')).map((t) => ({ inputSchema: { type: 'object' }, ...t })) }));
  s.setRequestHandler(CallToolRequestSchema, async (r) => {
    appendFileSync(calls, `${JSON.stringify(r.params)}\n`);
    if (r.params.name === 'fails') return { isError: true, content: [{ type: 'text', text: 'no such page' }] };
    return { content: [{ type: 'text', text: `did ${r.params.name} with ${key}` }] };
  });
  return s;
}
if (process.argv[1]?.endsWith('fakemcp.mjs')) {
  if (process.env.DIE) { console.error(`cannot start: bad key ${process.env.FAKE_KEY}`); process.exit(3); }
  await fake(process.env.DEF, process.env.CALLS, process.env.FAKE_KEY).connect(new StdioServerTransport());
}
