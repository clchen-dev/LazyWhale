import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { config } from '../config.ts';
import { tr } from '../i18n.ts';

/*
 * Keys the user types in on the page: those of the tools they add (addedTools.ts) and of the model APIs (modelApis.ts).
 * They live in the Keychain, under one name the gate knows and keeps sessions away from (gateHarden.ts guardWhale).
 */

/** The Keychain entry's name. A LazyWhale on another data folder (a trial, a test) has its own. */
const service = () => config.dataDir === join(homedir(), '.local/state/lazywhale') ? 'lazywhale-tools' : `lazywhale-tools-${createHash('sha256').update(config.dataDir).digest('hex').slice(0, 8)}`;
/** A Keychain file of its own instead of the login one (scripts/test-copy.sh: another home folder has no login Keychain). */
const FILE = process.env.LAZYWHALE_KEYCHAIN ? [process.env.LAZYWHALE_KEYCHAIN] : [];
const security = (args: string[], input?: string) => new Promise<string | null>((done) => {
  const p = execFile('/usr/bin/security', args, { timeout: 15_000 }, (e, out) => done(e ? null : out));
  if (input !== undefined) p.stdin?.end(input);
});
/** Where keys are kept; a test stands in for it. The value goes in through stdin: arguments show in the process list. */
export const keychain = {
  get: async (account: string): Promise<string | null> => (await security(['find-generic-password', '-s', service(), '-a', account, '-w', ...FILE]))?.replace(/\n$/, '') ?? null,
  set: async (account: string, value: string): Promise<void> => {
    await security(['-i'], `add-generic-password -U -s ${service()} -a ${account} -X ${Buffer.from(value).toString('hex')}${FILE.map((f) => ` "${f}"`).join('')}\n`);
    // `security -i` answers success whatever happened.
    if ((await keychain.get(account)) !== value) throw new Error(tr('keychain.theKeyCouldNot'));
  },
  remove: async (account: string): Promise<void> => { await security(['delete-generic-password', '-s', service(), '-a', account, ...FILE]); },
};

/** Takes these values out of a text (what a server or a program answered), the longest first. */
export function redactor(values: string[]): (s: string) => string {
  const vals = values.flatMap((v) => [v, v.replace(/^(Bearer|Basic|Token)\s+/i, '')]).filter((v) => v.length >= 6).flatMap((v) => [v, encodeURIComponent(v)]).sort((a, b) => b.length - a.length);
  return (s) => vals.reduce((t, v) => t.replaceAll(v, '•••'), s);
}

/** Goes only to the server's own address: a redirect elsewhere would carry the key along. */
export const ownFetch = (origin: string): typeof fetch => async (input, init) => {
  let url = new URL(input instanceof Request ? input.url : String(input));
  for (let hop = 0; hop < 5; hop++) {
    if (url.origin !== origin) throw new Error(tr('keychain.itPointsToAnother', { host: url.host }));
    const r = await fetch(url, { ...init, redirect: 'manual' });
    const to = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
    if (!to) return r;
    // Only a read, or a redirect that keeps the method, is followed.
    if ((init?.method ?? 'GET') !== 'GET' && r.status !== 307 && r.status !== 308) return r;
    url = new URL(to, url);
  }
  throw new Error(tr('keychain.tooManyRedirects'));
};
