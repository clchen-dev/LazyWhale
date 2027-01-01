import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { config } from '../config.ts';
import { db, kv } from '../db.ts';
import { L } from '../i18n.ts';
import { isLocalHost } from './gateHarden.ts';

/*
 * Signing in to a tool's link in the browser (OAuth 2.1 as MCP uses it), for core/addedTools.ts. The SDK does the
 * protocol; here is where its state lives, which addresses it may ask, and the way back from the browser.
 *
 * What a sign-in gives can be longer than a Keychain entry LazyWhale can write, and it changes at each renewal. So the
 * Keychain holds one random key per tool, and the sign-in itself is in the database, encrypted with that key.
 */

/** Where the browser comes back to. Registered with the service, so it must stay the same for one tool. */
export const LOGIN_PATH = '/api/tools/login';
const backTo = () => `http://127.0.0.1:${config.port}${LOGIN_PATH}`;
const row = (id: string) => `tools.login.${id}`;

interface Saved { back: string; client?: OAuthClientInformationMixed; tokens?: OAuthTokens; until?: number; found?: OAuthDiscoveryState }

const seal = (key: Buffer, v: unknown) => {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(v), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
};
const unseal = (key: Buffer, s: string): unknown => {
  const b = Buffer.from(s, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
};

/** One tool's sign-in, as the SDK asks for it. Not kept anywhere until `keepAs`. */
export class ToolLogin implements OAuthClientProvider {
  /** Where the user signs in; set when the service asked for it. */
  page: URL | null = null;
  /** It answered that it wants a sign-in, or a key. */
  asked = false;
  readonly key = randomBytes(24).toString('base64url');
  private verifier = '';
  private at: { id: string; key: Buffer } | null = null;
  private renewing: Promise<unknown> | null = null;
  constructor(readonly server: string, private readonly plain: typeof fetch, private s: Saved = { back: backTo() }) {}

  static async load(id: string, server: string, plain: typeof fetch, secret: string | null): Promise<ToolLogin> {
    const kept = kv.get<string>(row(id));
    let s: Saved | undefined;
    // Another key, or a broken row: sign in again.
    try { if (kept && secret) s = unseal(Buffer.from(secret, 'hex'), kept) as Saved; } catch { /* below */ }
    const l = new ToolLogin(server, plain, s);
    if (secret) l.at = { id, key: Buffer.from(secret, 'hex') };
    return l;
  }
  static newSecret = () => randomBytes(32).toString('hex');
  static forget(id: string) { db.prepare('DELETE FROM kv WHERE key = ?').run(row(id)); }
  keepAs(id: string, secret: string) { this.at = { id, key: Buffer.from(secret, 'hex') }; this.save(); }
  private save() { if (this.at) kv.set(row(this.at.id), seal(this.at.key, this.s)); }

  /** What must not show in an answer or an error. */
  secrets = (): string[] => [this.s.tokens?.access_token, this.s.tokens?.refresh_token, (this.s.client as { client_secret?: string } | undefined)?.client_secret].filter((v): v is string => !!v);
  get redirectUrl() { return this.s.back; }
  get clientMetadata() { return { client_name: 'LazyWhale', redirect_uris: [this.s.back], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; }
  state = () => this.key;
  clientInformation = () => this.s.client;
  saveClientInformation = (c: OAuthClientInformationMixed) => { this.s.client = c; this.save(); };
  tokens = () => this.s.tokens;
  saveTokens = (t: OAuthTokens) => {
    // A renewal may leave the refresh token out: the old one stays good.
    this.s.tokens = { ...(t.refresh_token || !this.s.tokens?.refresh_token ? {} : { refresh_token: this.s.tokens.refresh_token }), ...t };
    this.s.until = t.expires_in ? Date.now() + t.expires_in * 1000 : undefined;
    this.save();
  };
  codeVerifier = () => this.verifier;
  saveCodeVerifier = (v: string) => { this.verifier = v; };
  discoveryState = () => this.s.found;
  saveDiscoveryState = (f: OAuthDiscoveryState) => { this.s.found = f; this.save(); };
  redirectToAuthorization = (u: URL) => {
    // It is opened in the user's browser: a web page, and nothing else.
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocalHost(u.hostname))) throw new Error(L(`它提供的登录地址无法打开（${u.protocol}）。`, `Its sign-in address cannot be opened (${u.protocol}).`));
    this.page = u;
  };
  invalidateCredentials = (what: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') => {
    if (what === 'all' || what === 'client') delete this.s.client;
    if (what === 'all' || what === 'tokens') { delete this.s.tokens; delete this.s.until; }
    if (what === 'all' || what === 'discovery') delete this.s.found;
    if (what === 'all' || what === 'verifier') this.verifier = '';
    this.save();
  };

  /**
   * The service names the addresses it signs in at, so they are not the user's words: another host than the tool's own
   * must be a public https one, and a redirect to a further host is not followed.
   */
  fetch: typeof fetch = async (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input)), own = new URL(this.server);
    if (u.origin === own.origin) { const r = await this.plain(input, init); if (r.status === 401) this.asked = true; return r; }
    if (!isLocalHost(own.hostname) && (u.protocol !== 'https:' || isLocalHost(u.hostname))) throw new Error(L(`它要求转到一个不可信的登录地址（${u.host}），已停止。`, `It names a sign-in address it should not (${u.host}); not followed.`));
    return fetch(input, { ...init, redirect: 'manual' });
  };
  /** The browser came back with a code. */
  async finish(code: string, iss: string | null): Promise<void> {
    const want = this.s.found?.authorizationServerMetadata?.issuer;
    if (iss && want && iss !== want) throw new Error(L('登录结果来自另一个地址，未采用。', 'The sign-in came back from another address; not used.'));
    if (await auth(this, { serverUrl: this.server, authorizationCode: code, fetchFn: this.fetch }) !== 'AUTHORIZED') throw new Error(L('登录未完成。', 'The sign-in did not complete.'));
  }
  /** Renews in time and once for all calls: two renewals at the same moment would void each other. */
  async fresh(): Promise<void> {
    if (!this.s.tokens?.refresh_token || !this.s.until || this.s.until > Date.now() + 60_000) return;
    this.renewing ??= auth(this, { serverUrl: this.server, fetchFn: this.fetch }).catch(() => {}).finally(() => { this.renewing = null; });
    await this.renewing;
  }
}

/** A sign-in the browser is out on. The page asks how it went by its key; the browser's way back names the same key. */
interface Out { login: ToolLogin; done: (l: ToolLogin) => Promise<string>; at: number; state: 'waiting' | 'working' | 'ok' | 'failed'; error: string | null; detail: string | null; server: string | null }
const out = new Map<string, Out>();
const WAIT_MS = 15 * 60_000;

/** `done` runs once the user is signed in and says which tool it was for. */
export function sendOut(login: ToolLogin, done: Out['done']): { key: string; url: string } {
  for (const [k, o] of out) if (Date.now() - o.at > WAIT_MS || out.size >= 20) out.delete(k);
  out.set(login.key, { login, done, at: Date.now(), state: 'waiting', error: null, detail: null, server: null });
  return { key: login.key, url: login.page!.href };
}
export function howItWent(key: string): Pick<Out, 'state' | 'error' | 'detail' | 'server'> {
  const o = out.get(key);
  if (!o || (o.state === 'waiting' && Date.now() - o.at > WAIT_MS)) return { state: 'failed', error: L('登录超时，请重试。', 'The sign-in timed out; try again.'), detail: null, server: null };
  return { state: o.state === 'working' ? 'waiting' : o.state, error: o.error, detail: o.detail, server: o.server };
}
/** The browser is back. Each sign-in is taken once. */
export async function cameBack(q: { state?: string; code?: string; error?: string; error_description?: string; iss?: string }): Promise<{ ok: boolean; text: string }> {
  const o = q.state ? out.get(q.state) : undefined;
  if (!o || o.state !== 'waiting' || Date.now() - o.at > WAIT_MS) return { ok: false, text: L('这次登录已过期或已使用过。请回到懒鲸重新登录。', 'This sign-in is over or was used before. Go back to LazyWhale and try again.') };
  o.state = 'working';
  try {
    if (!q.code) throw new Error(q.error === 'access_denied' ? L('你没有同意授权，所以没有连接。', 'You did not allow it, so it is not connected.') : L(`登录被拒绝：${String(q.error_description ?? q.error ?? '').slice(0, 300)}`, `It refused the sign-in: ${String(q.error_description ?? q.error ?? '').slice(0, 300)}`));
    await o.login.finish(q.code, q.iss ?? null);
    o.server = await o.done(o.login);
    o.state = 'ok';
    return { ok: true, text: L('登录成功，可以关闭此页，回到懒鲸。', 'You are signed in. Close this page and go back to LazyWhale.') };
  } catch (e) {
    const clean = (s: string) => o.login.secrets().reduce((t, v) => t.replaceAll(v, '•••'), s);
    o.state = 'failed'; o.error = clean((e as Error).message).slice(0, 600);
    const d = (e as { detail?: unknown }).detail;
    o.detail = typeof d === 'string' ? clean(d) : null;
    return { ok: false, text: o.error };
  }
}
