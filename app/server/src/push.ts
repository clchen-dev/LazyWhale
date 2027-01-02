// Notifications on the user's phone (docs/PHONE.md "通知"): Web Push, with nothing in between but the push service of the
// phone's own browser (Apple, Google, Mozilla, Microsoft). The text is encrypted for that one phone before it leaves this
// Mac (RFC 8291), so the service carries it without being able to read it. A phone joins by a switch on its own page.
// Nothing goes out while the phone could not open LazyWhale: Remote access off, or its https address off.
import { createCipheriv, createECDH, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DesktopNote, NoteLink, PhonePush } from '@ws/shared';
import { config } from './config.ts';
import { remote } from './core/remote.ts';
import { kv } from './db.ts';
import { changed } from './bus.ts';
import { tr } from './i18n.ts';
import { logger } from './core/log.ts';

const log = logger('push');

interface Phone { id: string; name: string; endpoint: string; p256dh: string; auth: string; addedAt: string }
const KEY = 'push.phones', MOST = 10;
const phones = () => kv.get<Phone[]>(KEY) ?? [];
const save = (l: Phone[]) => { kv.set(KEY, l); changed('settings'); };
const b64 = (b: Buffer | ArrayBuffer) => Buffer.from(b as ArrayBuffer).toString('base64url');
const idOf = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

/** This Mac's own key pair: a push service takes messages for a phone only from the key the phone joined with. */
function keys() {
  const file = join(config.dataDir, 'push-key.json');
  if (!existsSync(file)) writeFileSync(file, JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })), { mode: 0o600 });
  const jwk = JSON.parse(readFileSync(file, 'utf8')) as { x: string; y: string; d: string; kty: string; crv: string };
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { pub: b64(pub), key: createPrivateKey({ key: jwk, format: 'jwk' }) };
}

/** The push services of the browsers there are. Anything else could be an address inside the user's network. */
const SERVICE = /(^|\.)(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

export const pushState = (): PhonePush => ({ key: keys().pub, phones: phones().map(({ id, name, addedAt }) => ({ id, name, addedAt })) });

export function addPhone(sub: unknown, userAgent: string): PhonePush {
  const s = (sub ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  let at: URL | null = null;
  try { at = new URL(String(s.endpoint)); } catch { /* not an address */ }
  const p256dh = String(s.keys?.p256dh ?? ''), auth = String(s.keys?.auth ?? '');
  const point = Buffer.from(p256dh, 'base64url');
  if (!at || at.protocol !== 'https:' || at.port || at.href.length > 2000 || !SERVICE.test(at.hostname) || point.length !== 65 || point[0] !== 4 || Buffer.from(auth, 'base64url').length !== 16) {
    throw Object.assign(new Error('Not a push subscription'), { statusCode: 400 });
  }
  const id = idOf(at.href);
  const name = /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad' : /Android/.test(userAgent) ? 'Android' : tr('push.aBrowser');
  save([...phones().filter((p) => p.id !== id), { id, name, endpoint: at.href, p256dh, auth, addedAt: new Date().toISOString() }].slice(-MOST));
  return pushState();
}
export function dropPhone(id: string): PhonePush { save(phones().filter((p) => p.id !== id)); return pushState(); }

/** One message for one phone, as RFC 8291 has it (aes128gcm, a single record). */
export function seal(text: string, p256dh: string, auth: string, salt = randomBytes(16), own?: Buffer): Buffer {
  const me = createECDH('prime256v1');
  if (own) me.setPrivateKey(own); else me.generateKeys();
  const theirs = Buffer.from(p256dh, 'base64url'), mine = me.getPublicKey();
  const derive = (secret: Buffer, s: Buffer, info: Buffer | string, n: number) => Buffer.from(hkdfSync('sha256', secret, s, info, n));
  const ikm = derive(me.computeSecret(theirs), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const c = createCipheriv('aes-128-gcm', derive(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), derive(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

/** Says which LazyWhale sends it. `sub` has to be a contact; nobody's own address goes out. */
function pass(endpoint: string, k = keys()): string {
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const said = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:lazywhale@example.com' })}`;
  return `vapid t=${said}.${b64(sign('sha256', Buffer.from(said), { key: k.key, dsaEncoding: 'ieee-p1363' }))}, k=${k.pub}`;
}

/** Where a tap goes: the same addresses as a click on a desktop notification (app/web/src/lib/noteLinks.ts). */
const addressOf = (l: NoteLink) => l.page === 'task' ? `/task/${encodeURIComponent(l.id.replace(/^M-(?=\d+$)/, ''))}`
  : l.page === 'settings' ? `/settings/${l.section}` : l.page === 'machine' ? '/settings/machine'
  : l.tab === 'signals' ? '/inbox' : l.tab === 'status' ? '/background/status' : `/waiting${l.task ? `?task=${encodeURIComponent(l.task)}` : ''}`;

interface Message { title: string; body: string; tag: string; url: string }
type Post = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: Buffer }) => Promise<{ status: number; text(): Promise<string> }>;
let post: Post = (url, init) => fetch(url, { ...init, body: new Uint8Array(init.body), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
/** For the test: no push service is asked. */
export const sendThrough = (p: Post) => { post = p; };

const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** To every phone that joined. A phone whose browser has ended it is forgotten. */
async function send(m: Message): Promise<{ sent: number; error?: string }> {
  if (config.observe || !remote()?.secure) return { sent: 0, error: tr('push.httpsIsOff') };
  const text = JSON.stringify({ ...m, title: clip(m.title, 120), body: clip(m.body, 300) });
  let sent = 0, error: string | undefined;
  await Promise.all(phones().map(async (p) => {
    try {
      const topic = createHash('sha256').update(m.tag).digest('base64url').slice(0, 32);
      const r = await post(p.endpoint, { method: 'POST', headers: { authorization: pass(p.endpoint), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high', topic }, body: seal(text, p.p256dh, p.auth) });
      if (r.status === 404 || r.status === 410) { save(phones().filter((x) => x.id !== p.id)); error = tr('push.phoneHasEndedIt', { phone: p.name }); } else if (r.status >= 300) throw new Error(`${r.status} ${(await r.text()).slice(0, 120)}`.trim());
      else sent++;
    } catch (e) { error = e instanceof Error ? e.message : String(e); log.warn(`${p.name}: ${error}`); }
  }));
  return { sent, ...(error ? { error } : {}) };
}

export const pushNote = (n: DesktopNote) => send({ title: n.subtitle ? `${n.title} · ${n.subtitle}` : n.title, body: n.body, tag: n.tag, url: addressOf(n.link) });
export const pushTest = () => send({ title: 'LazyWhale', body: tr('push.itWorks'), tag: `test-${Date.now()}`, url: '/' });
