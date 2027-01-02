import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { definePlugin, PluginError, type PluginContext } from '@lazywhale/plugin-sdk';
import { addressOf, nothing, oursIn, readStatus, takenIn, type Net, type Serve, type Served, type Status } from './net.ts';

/*
 * LazyWhale on the user's phone, over their own Tailscale network (docs/PHONE.md). LazyWhale keeps listening on this Mac
 * only; `tailscale serve` brings the phone's requests in, and LazyWhale lets in the account this Mac is signed in with
 * (ctx.remote). Turned on, the plugin opens that by itself; turned off, it takes away what it added and nothing else.
 * It never uses Funnel, which would open LazyWhale to the internet.
 */

/** `busy`: every port it may use is taken. `gone`: somebody closed it by hand. */
type Problem = 'busy' | 'gone' | 'failed';
interface Kept { target?: string; /** Also over https. */ https?: boolean; /** When each device last opened it, by its address. */ seen?: Record<string, string> }

let ctx: PluginContext;
let target = '';
let kept: Kept = {};
/** Which Mac and account the door was last opened for. */
let opened = '';
/** What LazyWhale was last told: there is an https address. */
let secured = false;
let problem: { kind: Problem; text: string } | null = null;
let told = '';

const keep = (p: Kept) => { kept = { ...kept, ...p }; ctx.storage.set('kept', kept); };
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const cli = () => (process.env.LAZYWHALE_TAILSCALE ? [process.env.LAZYWHALE_TAILSCALE] : ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', APP]).find((p) => existsSync(p)) ?? null;
function run(cmd: string, args: string[], timeout = 10_000): Promise<string> {
  return new Promise((ok, bad) => {
    // The app's own program is the command line only when told so; without it, it would open the app.
    const child = execFile(cmd, args, { timeout, maxBuffer: 32 << 20, env: { ...process.env, TAILSCALE_BE_CLI: '1' } }, (e, out, err) => {
      if (e) bad(new Error((err || out || e.message).trim().split('\n').slice(0, 4).join(' ').slice(0, 400))); else ok(out);
    });
    child.stdin?.end();
  });
}
async function tailscale(args: string[], timeout?: number) { const c = cli(); if (!c) throw new Error('no tailscale'); return run(c, args, timeout); }

async function look(): Promise<Net> {
  if (!cli()) return nothing('missing');
  try { return readStatus(JSON.parse(await tailscale(['status', '--json'])) as Status); } catch { return nothing('closed'); }
}
const served = async () => JSON.parse((await tailscale(['serve', 'status', '--json'])).trim() || '{}') as Serve;

/** Something on this Mac answers there already, and serving would stand in its way. */
const answers = (ip: string, port: number) => new Promise<boolean>((done) => {
  const s = connect({ host: ip, port, timeout: 700 });
  const end = (v: boolean) => { s.destroy(); done(v); };
  s.once('connect', () => end(true)).once('error', () => end(false)).once('timeout', () => end(false));
});

/** Opens one address, on the first port nothing uses. Another program's is never taken over. */
async function serve(net: Net, https: boolean) {
  const now = await served();
  if (oursIn(now, target).some((s) => s.https === https && s.host === net.name)) return;
  const taken = takenIn(now);
  for (const port of https ? [443, 8443, 10443] : [80, 8080, 8860]) {
    if (taken.has(port) || (net.ip && await answers(net.ip, port))) continue;
    await tailscale(['serve', '--bg', `--${https ? 'https' : 'http'}=${port}`, target], 20_000);
    return;
  }
  problem = { kind: 'busy', text: '' };
}
async function unserve(to: string, which: (s: Served) => boolean = () => true) {
  for (const s of oursIn(await served(), to).filter(which)) await tailscale(['serve', `--${s.https ? 'https' : 'http'}=${s.port}`, 'off']);
}

/** One thing at a time: a check must not meet a half-made change. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(f: () => Promise<T>) => { const p = turn.then(f); turn = p.catch(() => undefined); return p; };

/**
 * Looks at Tailscale and says what is there. It opens the door when this Mac is ready for the first time, or has another
 * name or account, or the user asks (`fix`). Otherwise it leaves alone what somebody closed by hand, and says so.
 */
async function check(fix = false) {
  const net = await look();
  let ours: Served[] = [];
  if (net.mac === 'ready') {
    const who = `${net.name} ${net.login}`;
    try {
      const door = { names: [...new Set([net.name!, net.short!])], login: net.login! };
      await ctx.remote.set({ ...door, secure: secured });
      if (fix || opened !== who) {
        problem = null;
        opened = who;
        if (kept.target && kept.target !== target) await unserve(kept.target);
        keep({ target });
        await serve(net, false);
        if (kept.https && net.certificates) await serve(net, true);
      }
      ours = oursIn(await served(), target).filter((s) => s.host === net.name);
      const secure = ours.some((s) => s.https);
      if (secure !== secured) { secured = secure; await ctx.remote.set({ ...door, secure }); }
      if (ours.length) problem = null; else problem ??= { kind: 'gone', text: '' };
    } catch (e) { ctx.log.error(e); problem = { kind: 'failed', text: textOf(e) }; }
  } else problem = null;
  const seen = { ...kept.seen };
  for (const [ip, at] of Object.entries(await ctx.remote.seen())) if (!seen[ip] || seen[ip]! < at) seen[ip] = at;
  const latest = Object.fromEntries(Object.entries(seen).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 30));
  if (JSON.stringify(latest) !== JSON.stringify(kept.seen ?? {})) keep({ seen: latest });
  const best = ours.find((s) => s.https) ?? ours[0];
  const state = {
    mac: net.mac, login: net.login, device: net.short, problem: problem?.kind ?? null, error: problem?.text || null,
    // Over http the one-word name: browsers take the full one for a public site and warn before they open it (Chrome 154).
    // A certificate is made out to the full name only.
    address: best && net.name ? addressOf(best.https ? net.name : net.short!, best) : null,
    full: best && !best.https && net.name ? addressOf(net.name, best) : null,
    https: { able: net.certificates, on: !!best?.https },
    phones: net.phones.map((p) => ({ name: p.name, online: p.online, openedAt: p.ips.map((ip) => kept.seen?.[ip] ?? '').sort().pop() || null })),
    strangers: net.strangers,
  };
  const say = JSON.stringify(state);
  if (told && told !== say) ctx.changed();
  told = say;
  return state;
}
const state = (fix = false) => inTurn(() => check(fix));
const openOnMac = (args: string[]) => run('/usr/bin/open', args).catch(() => { throw new PluginError(ctx.tr('couldNotOpen')); });

export default definePlugin({
  activate(c) {
    ctx = c;
    target = `http://127.0.0.1:${c.config.get<number>('port')}`;
    kept = c.storage.get<Kept>('kept') ?? {};
    opened = ''; secured = false; problem = null; told = '';
    c.commands.handle('state', () => state());
    c.commands.handle('retry', () => state(true));
    // Its window, or the page to sign in on: on this Mac.
    c.commands.handle('app', async () => {
      const net = await look();
      await openOnMac(net.mac === 'signed-out' && net.signIn ? [net.signIn] : ['-a', 'Tailscale']);
      return state();
    });
    c.commands.handle('connect', async () => {
      try { await tailscale(['up'], 30_000); } catch (e) { throw new PluginError(c.tr('couldNotConnect', { message: textOf(e) })); }
      return state();
    });
    c.commands.handle<{ on?: unknown }>('https', async (a) => {
      const on = a.on === true;
      await inTurn(async () => {
        const net = await look();
        if (net.mac !== 'ready' || (on && !net.certificates)) throw new PluginError(c.tr('httpsIsNotReady'), 409);
        keep({ https: on });
        if (!on) await unserve(target, (s) => s.https);
      });
      return state(true);
    });
    c.schedules.handle('check', () => state());
  },
  async deactivate(why) {
    // LazyWhale starting again must not cut the phone off for good.
    if (why !== 'off') return;
    await ctx.remote.set(null).catch(() => undefined);
    if (cli()) await inTurn(() => unserve(target));
  },
});
