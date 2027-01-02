// Runs an agent that speaks over its stdin and stdout (ACP) and puts that on a Unix socket, so the agent outlives
// LazyWhale: node stdioBridge.mjs <socket> <program> [arguments]. One line is one JSON object.
//   to the plugin:   {hello:{boot}} first, then {n, m}: message m of the agent, numbered
//   from the plugin: {m}: for the agent; {ack:n}: everything up to n is dealt with and need not be kept
// What is not acked is sent again on a new connection, and a question of the agent's until it is answered.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';

const [socket, program, ...args] = process.argv.slice(2);
process.umask(0o077);
const boot = randomUUID();
// In a session of its own, so it has no terminal to type into.
const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'], detached: true });
let kept = [], n = 0, acked = 0, client = null;
const open = new Map(); // the agent's questions nobody answered yet: id → number

const lines = (stream, f) => {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l); } catch { continue; } if (m && typeof m === 'object') f(m); } });
};
const tidy = () => { const asked = new Set(open.values()); kept = kept.filter((x) => x.n > acked || asked.has(x.n)); };

lines(child.stdout, (m) => {
  const x = { n: ++n, m };
  if (typeof m.method === 'string' && m.id !== undefined && m.id !== null) open.set(JSON.stringify(m.id), x.n);
  kept.push(x);
  client?.write(`${JSON.stringify(x)}\n`);
});
child.stdin.on('error', () => undefined);
child.on('error', (e) => { console.error(e.message); process.exit(1); });
const end = (signal) => { try { process.kill(-child.pid, signal); } catch { /* gone */ } };
child.on('exit', (code, signal) => { if (signal) console.error(`the agent was ended by ${signal}`); end('SIGKILL'); process.exit(code ?? 1); });
for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(s, () => { end('SIGTERM'); setTimeout(() => { end('SIGKILL'); process.exit(0); }, 1000); });

createServer((c) => {
  client?.destroy();
  client = c;
  c.on('error', () => undefined);
  c.on('close', () => { if (client === c) client = null; });
  c.write(`${JSON.stringify({ hello: { boot } })}\n${kept.map((x) => `${JSON.stringify(x)}\n`).join('')}`);
  lines(c, (x) => {
    if (typeof x.ack === 'number') { acked = Math.max(acked, x.ack); tidy(); return; }
    if (!x.m) return;
    if (x.m.method === undefined && open.delete(JSON.stringify(x.m.id))) tidy();
    child.stdin.write(`${JSON.stringify(x.m)}\n`);
  });
}).listen(socket);
