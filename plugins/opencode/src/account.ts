import type { ExecutorCheck, ExecutorSignIn, PluginContext } from '@lazywhale/plugin-sdk';
import { list, obj, type Obj } from './acp.ts';
import { ENV, GO, ONLY_GO } from './settings.ts';

/*
 * The user's own OpenCode account and its Go subscription (docs/MODEL-ACCESS.md). Everything here is OpenCode's own
 * `opencode auth`: it opens the page to sign in on, waits for the user there, and keeps the login in the folder LazyWhale
 * gives it, apart from the one the user has in their terminal. Nothing of the login passes through here: a listing holds the
 * account's name and whether it still counts.
 */

const MINUTE = 60_000;
/** Only for plugins/opencode/test/opencodego.mts: answers `opencode auth` and `opencode models` in place of a real account. */
const PLAYED_BY = process.env.LAZYWHALE_OPENCODE_TEST_ACCOUNT;
/** The colors and cursor moves of its output. */
const plain = (x: string) => x.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
/** What of the environment it needs: where programs are, and the proxy this Mac goes through. */
const envOf = (home: string) => Object.fromEntries(Object.entries({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|TMPDIR|LANG|(https?|all|no)_proxy)$/i.test(k))), HOME: home, ...ENV, OPENCODE_CONFIG_CONTENT: JSON.stringify(ONLY_GO),
}).filter((e): e is [string, string] => typeof e[1] === 'string'));

export interface Login { id: string; label: string; /** It has to be made anew. */ over: boolean }
/** The logins in `opencode auth list --format json`. */
export const loginsOf = (out: string): Login[] => {
  const i = out.indexOf('[');
  return i < 0 ? [] : list(JSON.parse(out.slice(i))).filter((x) => x.id === 'opencode').flatMap((x) => list(x.connections)).filter((c) => c.type === 'credential' && typeof c.id === 'string')
    .map((c: Obj) => ({ id: String(c.id), label: typeof c.label === 'string' ? c.label : '', over: obj(c.status).status === 'needs_auth' }));
};
/** The subscription's models in `opencode models`, without the provider's name. */
export const modelsOf = (out: string) => plain(out).split('\n').map((l) => l.trim()).filter((l) => l.startsWith(`${GO}/`)).map((l) => l.slice(GO.length + 1));
/** Does this error of a turn say that the sign-in is no longer good? */
export const signInEnded = (said: string) => /\b401\b|unauthori[sz]ed|(token|session|sign-?in|login|credentials?)[^"]{0,30}(expired|revoked|invalid)|(expired|invalid|revoked)[^"]{0,20}(token|session|credentials?)|not (logged|signed) in/i.test(said);
/** The page to sign in on, once it was told whole. */
export const pageOf = (out: string) => /(https:\/\/opencode\.ai\/[^\s"'<>]+)\s/.exec(plain(out))?.[1] ?? null;

/** `program`: where OpenCode is now. `changed`: what was known of the account no longer holds. */
export function account(ctx: PluginContext, program: () => string | null, changed: () => void) {
  const bin = () => PLAYED_BY ?? program();
  /** One of its commands, to its end. Both outputs are read: what it says goes into no log. */
  async function ask(home: string, args: string[], ms = 30_000): Promise<string> {
    const b = bin();
    if (!b) throw new Error(ctx.tr('opencodeIsNotInstalled'));
    const p = ctx.programs.start('account', b, [...args, '--standalone'], { cwd: home, env: envOf(home), onlyEnv: true, stdout: 'read', timeoutMs: ms });
    p.stdin.end();
    let out = '';
    p.stdout.on('data', (d) => { out = (out + String(d)).slice(-200_000); });
    const { code } = await p.ended;
    if (code !== 0) throw new Error(ctx.tr('opencodeDidNotSay'));
    return out;
  }
  const logins = async (home: string) => loginsOf(await ask(home, ['auth', 'list', '--format', 'json']));

  /** What stands between the user and a task on their subscription, now that the program is there. */
  async function look(home: string, version: string): Promise<ExecutorCheck & { models?: string[] }> {
    const l = await logins(home), one = l[0];
    if (!one) return { ok: false, version, problem: ctx.tr('notSignedIn'), need: 'signIn' };
    if (one.over) return { ok: false, version, problem: ctx.tr('signInIsOver'), need: 'signIn' };
    const models = modelsOf(await ask(home, ['models'])), who = one.label || 'OpenCode';
    return models.length ? { ok: true, version, who, models } : { ok: false, version, who, problem: ctx.tr('noSubscription', { who }) };
  }

  let signing: { state: ExecutorSignIn; end: () => void } | null = null;
  function start(home: string): ExecutorSignIn {
    if (signing && signing.state.state !== 'failed') return signing.state;
    const b = bin();
    if (!b) return { state: 'failed', url: null, error: ctx.tr('opencodeIsNotInstalled') };
    // LazyWhale opens the page, so that it also works when the user sits at another device.
    const p = ctx.programs.start('sign-in', '/bin/sh', ['-c', 'exec "$0" auth login --standalone opencode --method device 2>&1', b], { cwd: home, env: { ...envOf(home), BROWSER: '/usr/bin/true' }, onlyEnv: true, stdout: 'read', timeoutMs: 10 * MINUTE });
    p.stdin.end();
    const began = Date.now();
    const mine = signing = { state: { state: 'starting', url: null, error: null } as ExecutorSignIn, end: () => { void p.stop(); } };
    let out = '';
    p.stdout.on('data', (d) => {
      out = (out + String(d)).slice(-8000);
      const url = pageOf(out);
      if (url && mine.state.state === 'starting') mine.state = { state: 'open', url, error: null };
    });
    void p.ended.then(async ({ code }) => {
      const l = code === 0 ? await logins(home).catch(() => []) : [];
      changed();
      if (signing !== mine) return;
      if (!l.some((x) => !x.over)) { mine.state = { state: 'failed', url: null, error: ctx.tr(Date.now() - began >= 10 * MINUTE ? 'notSignedInInTime' : 'signInDidNotWork') }; return; }
      signing = null;
      // A second login beside an old one that no longer counts would leave it open which one is used.
      for (const x of l) if (x.over) await ask(home, ['auth', 'logout', 'opencode', x.id]).catch((e) => ctx.log.warn(e));
    });
    return mine.state;
  }
  return {
    look,
    async signIn(home: string, act: 'start' | 'state' | 'cancel'): Promise<ExecutorSignIn> {
      if (act === 'start') return start(home);
      if (act === 'cancel') { const s = signing; signing = null; s?.end(); }
      return signing?.state ?? { state: 'idle', url: null, error: null };
    },
    async signOut(home: string): Promise<void> {
      try { for (const l of await logins(home)) await ask(home, ['auth', 'logout', 'opencode', l.id]); } finally { changed(); }
      if ((await logins(home)).length) throw new Error(ctx.tr('signOutDidNotWork'));
    },
  };
}
