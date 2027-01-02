import { RateLimited, SignInNeeded } from '@lazywhale/plugin-sdk';
import { existsSync, readFileSync } from 'node:fs';
import { config } from '../config.ts';
import { run } from '../sh.ts';

/*
 * Slack's Web API with the user's own user token (xoxp-…). What is new there, the plugin reads (plugins/slack, through
 * core/appReads.ts, which keeps the token here).
 *
 * Token: Keychain item `signals.slackKeychain` (default slack-user-token), account = me.email. It comes from a Slack
 * app installed by the user with the user scopes search:read and users:read.
 */

let token: string | null = null;

/** The token in the file signals.slackTokenFile, when the file is there and not empty. */
function fileToken(): string | null {
  try { return existsSync(config.signals.slackTokenFile) ? readFileSync(config.signals.slackTokenFile, 'utf8').trim() || null : null; } catch { return null; }
}
/** macOS has a Keychain; elsewhere the `security` program does not exist and the file is the only place. */
const hasKeychain = process.platform === 'darwin';

async function auth(): Promise<string> {
  if (!token) {
    token = fileToken();
    if (!token && hasKeychain) {
      const r = await run('security', ['find-generic-password', '-s', config.signals.slackKeychain, '-a', config.me.email, '-w'], { timeoutMs: 10_000 });
      if (r.code === 0 && r.stdout.trim()) token = r.stdout.trim();
    }
    if (!token) throw new SignInNeeded(`No Slack user token: put it in ${config.signals.slackTokenFile} (mode 600)${hasKeychain ? ` or in the Keychain (${config.signals.slackKeychain})` : ''}`);
  }
  return token;
}

let hasToken: { at: number; yes: boolean } | null = null;
/** Whether the Keychain holds the Slack user token (checked without reading it, every 10 minutes at most). */
export async function hasSlackToken(at = Date.now()): Promise<boolean> {
  if (hasToken && at - hasToken.at < 10 * 60_000) return hasToken.yes;
  if (fileToken() || !hasKeychain) { hasToken = { at, yes: !!fileToken() }; return hasToken.yes; }
  const r = await run('security', ['find-generic-password', '-s', config.signals.slackKeychain, '-a', config.me.email], { timeoutMs: 10_000 });
  hasToken = { at, yes: r.code === 0 };
  return hasToken.yes;
}

/** Whether a Slack look uses the Web API: always with slackVia 'api', and with 'auto' when the Keychain has the token. */
export const slackViaApi = async () => config.signals.slackVia === 'api' || (config.signals.slackVia === 'auto' && await hasSlackToken());

/** What Slack answers when the token itself is no longer good (https://docs.slack.dev/reference/methods/auth.test#errors). */
const SIGNED_OUT = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive']);

/** `signal`: the watch hub's look; a look stopped at its deadline stops its HTTP calls too. */
export async function slackApi<T>(method: string, params: Record<string, string | number>, signal?: AbortSignal): Promise<T> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await fetch(`https://slack.com/api/${method}?${qs}`, { headers: { Authorization: `Bearer ${await auth()}` }, signal });
  if (res.status === 429) throw new RateLimited(`Slack ${method}: rate limited (retry after ${res.headers.get('retry-after') ?? '?'} s)`, Number(res.headers.get('retry-after')));
  const body = (await res.json()) as T & { ok: boolean; error?: string };
  if (!body.ok) {
    // A replaced or revoked token is read again from the Keychain on the next poll.
    const why = `Slack ${method}: ${body.error ?? 'not ok'}`;
    if (SIGNED_OUT.has(body.error ?? '')) { token = null; throw new SignInNeeded(why); }
    throw new Error(why);
  }
  return body;
}

/** The scopes the token has (Slack names them on every answer), read at most every 10 minutes; [] when there is no token. */
let scopes: { at: number; list: string[] } | null = null;
export async function slackScopes(at = Date.now()): Promise<string[]> {
  if (scopes && at - scopes.at < 10 * 60_000) return scopes.list;
  try {
    const res = await fetch('https://slack.com/api/auth.test', { headers: { Authorization: `Bearer ${await auth()}` } });
    scopes = { at, list: (res.headers.get('x-oauth-scopes') ?? '').split(',').map((s) => s.trim()).filter(Boolean) };
  } catch { scopes = { at, list: [] }; }
  return scopes.list;
}

/**
 * Posts a message as the user: in a channel, in a thread of it, or (channel = a user id) as a direct message. Needs
 * the token to have chat:write. Only ever called for a write the gate let through.
 */
export async function slackPost(channel: string, text: string, threadTs?: string | null): Promise<{ ts: string; channel: string }> {
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST', headers: { Authorization: `Bearer ${await auth()}`, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) }),
  });
  const body = (await res.json()) as { ok: boolean; error?: string; ts?: string; channel?: string };
  if (!body.ok) throw new Error(`Slack chat.postMessage: ${body.error ?? 'not ok'}`);
  return { ts: body.ts ?? '', channel: body.channel ?? channel };
}
