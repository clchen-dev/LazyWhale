import type { Health, Status } from '@ws/shared';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { config } from '../config.ts';
import { tr } from '../i18n.ts';
import { run } from '../sh.ts';
import { agentPlugins } from './extensions.ts';
import { listApis } from './modelApis.ts';

/*
 * Is the network up? Two questions, so the page can say whose trouble it is:
 *   1. the internet: does this Mac get out, over whatever it is connected to right now (Wi-Fi, a cable, a VPN);
 *   2. the AI services: does the service of each agent that is on, and of each model API the user added, answer.
 * curl asks, not fetch: it takes the proxy variables (HTTPS_PROXY, …) LazyWhale was started with, as the agents do.
 * Nothing about the user is sent, and any answer counts: this says nothing about a sign-in or what is left of a plan.
 */

/** The page every Mac asks by itself to see whether a network lets it out. */
const APPLE = 'http://captive.apple.com/hotspot-detect.html';

/** A test's stand-ins for the three programs; they are looked up as usual otherwise. */
let bin = '';
export const setReachBin = (dir: string) => { bin = `${dir}/`; };

interface Answer { code: number; ms: number; body: string }
/** null: no answer, also not the second time. */
async function ask(url: string, head: boolean): Promise<Answer | null> {
  for (let i = 0; i < 2; i++) {
    const r = await run(`${bin}curl`, ['-q', '-s', ...(head ? ['-I'] : []), '-m', '5', '-w', '\n%{http_code} %{time_total}', url], { timeoutMs: 8000 });
    const m = /\n(\d{3}) ([\d.,]+)\s*$/.exec(r.stdout);
    if (r.code === 0 && m && m[1] !== '000') return { code: Number(m[1]), ms: Math.round(Number(m[2]!.replace(',', '.')) * 1000), body: r.stdout.slice(0, m.index) };
  }
  return null;
}

/** What the Mac goes out through now: "Wi-Fi", "VPN", the name of the port. */
async function through(): Promise<string | null> {
  const dev = /interface: (\S+)/.exec((await run(`${bin}route`, ['-n', 'get', 'default'], { timeoutMs: 3000 })).stdout)?.[1];
  if (!dev) return null;
  if (/^(utun|ppp|ipsec)/.test(dev)) return 'VPN';
  const ports = (await run(`${bin}networksetup`, ['-listallhardwareports'], { timeoutMs: 5000 })).stdout;
  return new RegExp(`Hardware Port: (.+)\\nDevice: ${dev}\\n`).exec(ports)?.[1] ?? null;
}

export interface Service { id: string; name: string; url: string }
const local = (host: string) => host === 'localhost' || host.endsWith('.local') || /^(127\.|0\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(host);
/** The services in use, each address once: Claude Code's, the agents' of the plugins that are on, the user's model APIs (not one on this Mac or the network at home: it does not need the internet). */
export function servicesInUse(): Service[] {
  const all: Service[] = [
    ...(existsSync(config.claude) ? [{ id: 'claude', name: 'Claude', url: 'https://api.anthropic.com/' }] : []),
    ...agentPlugins().filter((a) => a.on && a.service).map((a) => ({ id: a.id, name: a.title, url: a.service! })),
    ...listApis().list.flatMap((a) => { try { const u = new URL(a.base); return local(u.hostname) ? [] : [{ id: `api:${a.id}`, name: a.name, url: `${u.origin}/` }]; } catch { return []; } }),
  ];
  return all.filter((s, i) => all.findIndex((x) => x.url === s.url) === i);
}

const serviceHealth = (s: Service, a: Answer | null, out: boolean): Health => {
  const host = new URL(s.url).host;
  if (!a) return out ? { state: 'bad', text: tr('reach.noAnswer', { host }) } : { state: 'unknown', text: tr('reach.waitsForTheInternet') };
  if (a.code >= 500) return { state: 'bad', text: tr('reach.itsOwnTrouble', { host, code: a.code }) };
  return { state: 'ok', text: `${host} · ${a.ms} ms` };
};

/** Both, as rows of the connections list. */
export async function reach(services = servicesInUse()): Promise<Status['access']> {
  const [apple, port, answers] = await Promise.all([ask(APPLE, false), through(), Promise.all(services.map((s) => ask(s.url, true)))]);
  const free = !!apple && apple.code === 200 && /Success/.test(apple.body);
  // A company's network may keep Apple's page out and still let the services through. One that wants a sign-in first
  // (a hotel, an airport) answers that page itself, and cannot answer for an https address.
  const out = free || answers.some(Boolean);
  const net: Health = out ? { state: 'ok', text: [port, free ? `${apple.ms} ms` : null].filter(Boolean).join(' · ') || tr('reach.connected') }
    : { state: 'bad', text: apple ? tr('reach.wantsASignIn') : port ? tr('reach.noInternetOver', { port }) : tr('reach.notConnected') };
  return [
    { name: tr('reach.internet'), of: 'network', own: true, base: true, health: net },
    ...services.map((s, i): Status['access'][number] => ({ name: tr('reach.serviceOf', { name: s.name }), short: s.name, of: 'ai', base: true, health: serviceHealth(s, answers[i]!, out) })),
  ];
}

/** Changes when the Mac joins another network, or a service comes or goes: then it is time to look again. */
export const reachKey = (): string => JSON.stringify([
  Object.entries(networkInterfaces()).flatMap(([n, l]) => (l ?? []).filter((a) => !a.internal && a.family === 'IPv4').map((a) => `${n} ${a.address}`)).sort(),
  servicesInUse().map((s) => s.url),
]);
