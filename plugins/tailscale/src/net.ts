/*
 * What `tailscale status --json` and `tailscale serve status --json` say, as far as this plugin needs it. Only reads
 * what it is given: the commands are run in index.ts.
 */

/** Where this Mac stands. `closed`: the command is there, its service does not answer. */
export type Mac = 'missing' | 'closed' | 'signed-out' | 'off' | 'starting' | 'approval' | 'tagged' | 'no-names' | 'ready';
export interface Phone { name: string; online: boolean; ips: string[] }
export interface Net {
  mac: Mac;
  login: string | null;
  /** This Mac's name in the network: in full, and its first word. */
  name: string | null; short: string | null; ip: string | null;
  signIn: string | null;
  /** The network gives out certificates. */
  certificates: boolean;
  phones: Phone[];
  /** Phones of other accounts are in the network, and none of this one. */
  strangers: boolean;
}

interface Node { DNSName?: string; HostName?: string; OS?: string; UserID?: number; Online?: boolean; TailscaleIPs?: string[] | null; Tags?: string[] | null }
export interface Status { BackendState?: string; AuthURL?: string; Self?: Node | null; Peer?: Record<string, Node> | null; User?: Record<string, { LoginName?: string }> | null; CertDomains?: string[] | null; CurrentTailnet?: { MagicDNSEnabled?: boolean } | null }

const bare = (n: Node) => (n.DNSName ?? '').replace(/\.$/, '').toLowerCase();
const wordOf = (n: Node) => bare(n).split('.')[0] || n.HostName || '?';
export const nothing = (mac: Mac): Net => ({ mac, login: null, name: null, short: null, ip: null, signIn: null, certificates: false, phones: [], strangers: false });

export function readStatus(s: Status): Net {
  const self = s.Self ?? {}, name = bare(self) || null, login = s.User?.[String(self.UserID)]?.LoginName || null;
  const state = s.BackendState ?? '';
  const mac: Mac = state === 'NeedsLogin' || state === 'NoState' ? 'signed-out' : state === 'NeedsMachineAuth' ? 'approval' : state === 'Stopped' ? 'off' : state !== 'Running' ? 'starting'
    // A tagged computer belongs to no account, so there is nobody to let in.
    : self.Tags?.length || !login || login === 'tagged-devices' ? 'tagged'
    : !name || s.CurrentTailnet?.MagicDNSEnabled === false ? 'no-names' : 'ready';
  const phones = Object.values(s.Peer ?? {}).filter((p) => /^(ios|android)$/i.test(p.OS ?? '')), mine = phones.filter((p) => p.UserID === self.UserID && !p.Tags?.length);
  return {
    mac, login, name, short: name?.split('.')[0] ?? null, ip: self.TailscaleIPs?.[0] ?? null,
    signIn: /^https:\/\/[\w.-]+\//.test(s.AuthURL ?? '') ? s.AuthURL! : null,
    certificates: !!name && !!s.CertDomains?.some((d) => d.toLowerCase() === name),
    phones: mine.map((p) => ({ name: wordOf(p), online: !!p.Online, ips: p.TailscaleIPs ?? [] })).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    strangers: !mine.length && phones.length > 0,
  };
}

interface Web { Handlers?: Record<string, { Proxy?: string }> | null }
export interface Serve { TCP?: Record<string, { HTTP?: boolean; HTTPS?: boolean }> | null; Web?: Record<string, Web> | null; Foreground?: Record<string, Serve> | null }
export interface Served { port: number; https: boolean; host: string }

/** The addresses that lead to `target` and nowhere else. */
export function oursIn(s: Serve, target: string): Served[] {
  return Object.entries(s.Web ?? {}).flatMap(([at, web]) => {
    const i = at.lastIndexOf(':'), port = Number(at.slice(i + 1)), h = Object.entries(web.Handlers ?? {});
    if (h.length !== 1 || h[0]![0] !== '/' || h[0]![1].Proxy?.replace(/\/$/, '') !== target) return [];
    return [{ host: at.slice(0, i).toLowerCase(), port, https: !!s.TCP?.[String(port)]?.HTTPS }];
  });
}
/** Every port something is served on already. */
export const takenIn = (s: Serve): Set<number> => new Set([s, ...Object.values(s.Foreground ?? {})].flatMap((x) => [...Object.keys(x.TCP ?? {}), ...Object.keys(x.Web ?? {}).map((k) => k.slice(k.lastIndexOf(':') + 1))]).map(Number));
export const addressOf = (host: string, s: { port: number; https: boolean }) => `${s.https ? 'https' : 'http'}://${host}${s.port === (s.https ? 443 : 80) ? '' : `:${s.port}`}`;
