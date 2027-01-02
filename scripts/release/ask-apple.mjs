// Asks Apple how far its check of the files is that notarize.sh sent. It needs no Mac (Apple's Notary API), so none is kept
// busy by waiting.
//   node scripts/release/ask-apple.mjs <folder with the .submission files> [--minutes 30]     without minutes: asks once
// Needs APPLE_API_KEY (the .p8, as text), APPLE_API_KEY_ID and APPLE_API_ISSUER.
// Ends with 0 when Apple accepted every file, with 65 when it refused one, with 75 when it has not answered for all of them
// yet, and with 1 when it could not be asked (a key it does not take). What Apple's log says of a file is printed: it can hold warnings on a yes, too.
import { createPrivateKey, sign } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const API = 'https://appstoreconnect.apple.com/notary/v2/submissions';
const { APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER } = process.env;
const stop = (why) => { console.error(why); process.exit(1); };
const [folder, flag, minutes] = process.argv.slice(2);
if (!folder || (flag && (flag !== '--minutes' || !(Number(minutes) > 0)))) stop('usage: ask-apple.mjs <folder> [--minutes <number>]');
if (!APPLE_API_KEY || !APPLE_API_KEY_ID || !APPLE_API_ISSUER) stop('APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are needed');
const key = createPrivateKey(APPLE_API_KEY);

/** A pass for ten minutes; Apple takes none that is valid for more than twenty. */
function pass() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const text = `${b64({ alg: 'ES256', kid: APPLE_API_KEY_ID, typ: 'JWT' })}.${b64({ iss: APPLE_API_ISSUER, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
  return `${text}.${sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
/** The attributes of Apple's answer; null when it gave none this time. */
async function ask(path) {
  let r;
  try { r = await fetch(`${API}/${path}`, { headers: { authorization: `Bearer ${pass()}` }, signal: AbortSignal.timeout(30_000) }); } catch (e) { console.log(`Apple could not be reached: ${e.message}`); return null; }
  if (r.status === 401 || r.status === 403) stop(`Apple does not take the key (${r.status}): ${(await r.text()).slice(0, 500)}`);
  if (!r.ok) { console.log(`Apple answered ${r.status}`); return null; }
  return (await r.json().catch(() => null))?.data?.attributes ?? null;
}
async function log(id) {
  const url = (await ask(`${id}/logs`))?.developerLogUrl;
  const l = url ? await fetch(url, { signal: AbortSignal.timeout(30_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
  return l ? JSON.stringify({ status: l.status, summary: l.statusSummary, issues: l.issues }, null, 2) : "Apple's log could not be read";
}

const files = readdirSync(folder).filter((f) => f.endsWith('.submission')).sort().map((f) => ({ name: f.slice(0, -'.submission'.length), id: readFileSync(join(folder, f), 'utf8').split(' ')[0], status: '' }));
if (!files.length) stop(`${folder} has no .submission file`);
for (const f of files) if (!/^[0-9a-f-]{36}$/i.test(f.id)) stop(`${f.name}: its submission has no number of Apple's`);

const end = Date.now() + Number(minutes ?? 0) * 60_000, open = () => files.filter((f) => !f.status);
for (;;) {
  for (const f of open()) {
    const status = (await ask(f.id))?.status;
    if (!status || status === 'In Progress') continue;
    f.status = status;
    console.log(`${f.name}: ${status}\n${await log(f.id)}`);
  }
  if (!open().length || Date.now() >= end) break;
  await sleep(Math.min(30_000, end - Date.now()));
}
if (files.some((f) => f.status && f.status !== 'Accepted')) { console.error('Apple refused a file: nothing may be published.'); process.exit(65); }
if (open().length) { console.log(`Apple has not answered yet for: ${open().map((f) => f.name).join(', ')}`); process.exit(75); }
console.log('Apple accepted every file.');
