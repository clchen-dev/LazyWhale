#!/usr/bin/env node
// Writes app/server/src/core/apiPrices.json: what each model costs per million tokens, in US dollars, for the providers of
// app/server/src/core/apiProviders.ts, and how much fits in its context and its answer ("sizes"). From https://models.dev (MIT licence, https://github.com/anomalyco/models.dev).
//   node scripts/api-prices.mjs [api.json already fetched]
import { readFileSync, writeFileSync } from 'node:fs';
const IDS = ['anthropic', 'openai', 'google', 'xai', 'deepseek', 'moonshotai', 'moonshotai-cn', 'alibaba', 'alibaba-cn', 'minimax', 'minimax-cn', 'zhipuai', 'zai'];
const all = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : await (await fetch('https://models.dev/api.json')).json();
// input, output, cache read, cache write; null where the list says nothing.
const four = (c) => [c.input, c.output, c.cache_read ?? null, c.cache_write ?? null];
const providers = {}, sizes = {};
for (const id of IDS) {
  const models = {};
  for (const [name, m] of Object.entries(all[id].models).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (typeof m.cost?.input !== 'number' || typeof m.cost.output !== 'number') continue;
    // A longer context may cost more: [more than this many tokens, then the same four].
    const tiers = (m.cost.tiers ?? []).filter((t) => t.tier?.type === 'context').map((t) => [t.tier.size, ...four(t)]);
    models[name] = [...four(m.cost), ...(tiers.length ? [tiers] : [])];
  }
  providers[id] = models;
  sizes[id] = Object.fromEntries(Object.entries(all[id].models).filter(([, m]) => m.limit?.context > 0 && m.limit.output > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, m]) => [name, [m.limit.context, m.limit.output]]));
}
const at = new Date().toISOString().slice(0, 10);
const lines = (o) => Object.entries(o).map(([id, m]) => `  ${JSON.stringify(id)}: {\n${Object.entries(m).map(([n, c]) => `    ${JSON.stringify(n)}: ${JSON.stringify(c)}`).join(',\n')}\n  }`).join(',\n');
writeFileSync(new URL('../app/server/src/core/apiPrices.json', import.meta.url), `{ "at": "${at}", "from": "https://models.dev (MIT)", "providers": {\n${lines(providers)}\n}, "sizes": {\n${lines(sizes)}\n} }\n`);
console.log(at, Object.entries(providers).map(([k, v]) => `${k} ${Object.keys(v).length}`).join(', '));
