// Signs a release, so that an installed app can tell it from one somebody else put in its place.
//   node scripts/sign-release.mjs sign <version> <folder with the .dmg files>   prints the line for the release notes
//   node scripts/sign-release.mjs check <version> <folder> <notes file>        is the line in these notes for exactly these files?
//   node scripts/sign-release.mjs key <file>                                    makes a new key (once; see docs/MAC-APP.md)
// The key comes from UPDATE_SIGNING_KEY (a PEM, Ed25519). Its public half is app/mac/update-key.txt, built into the app.
// What is signed: the version, the number of the app's own shell (app/mac/shell.txt) and the SHA-256 of each file by platform.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mac = join(dirname(fileURLToPath(import.meta.url)), '../app/mac');
/** Signed along with the text, so that a signature made for something else is never one for an update. */
const FOR = 'lazywhale-update:v1:';
const PLATFORMS = ['macos-arm64', 'macos-x64'];
const raw = (key) => createPublicKey(key).export({ format: 'jwk' }).x;
const stop = (why) => { console.error(why); process.exit(1); };
/** The SHA-256 of the two disk images in `folder`, by platform. */
function sums(version, folder) {
  const names = readdirSync(folder).filter((f) => f.endsWith('.dmg')), files = {};
  for (const p of PLATFORMS) {
    const name = `LazyWhale-${version}-${p}.dmg`;
    if (!names.includes(name)) stop(`${name} is missing`);
    files[p] = createHash('sha256').update(readFileSync(join(folder, name))).digest('hex');
  }
  if (names.length !== PLATFORMS.length) stop(`unexpected files: ${names.join(', ')}`);
  return files;
}

const [what, arg, folder, notes] = process.argv.slice(2);
if (what === 'key' && arg) {
  if (existsSync(arg)) stop(`${arg} is there already`);
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(arg, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  console.log(raw(privateKey));
} else if (what === 'sign' && folder) {
  if (!/^\d{8}\.[1-9]\d*$/.test(arg)) stop('A version is the day and a number, such as 20270101.1');
  const pem = process.env.UPDATE_SIGNING_KEY;
  if (!pem) stop('UPDATE_SIGNING_KEY is not set: a release that is not signed is refused by every installed app');
  const key = createPrivateKey(pem);
  const own = readFileSync(join(mac, 'update-key.txt'), 'utf8').trim();
  if (raw(key) !== own) stop('UPDATE_SIGNING_KEY does not belong to app/mac/update-key.txt: installed apps would refuse this release');
  const files = sums(arg, folder);
  const text = Buffer.from(JSON.stringify({ version: arg, shell: Number(readFileSync(join(mac, 'shell.txt'), 'utf8')), files }));
  const signature = sign(null, Buffer.concat([Buffer.from(FOR), text]), key);
  if (!verify(null, Buffer.concat([Buffer.from(FOR), text]), createPublicKey(key), signature)) stop('the signature does not hold');
  console.log(`<!-- lazywhale-update:v1 ${text.toString('base64url')}.${signature.toString('base64url')} -->`);
} else if (what === 'check' && notes) {
  const line = /<!-- lazywhale-update:v1 ([\w-]+)\.([\w-]+) -->/.exec(readFileSync(notes, 'utf8'));
  if (!line) stop('the notes have no signature');
  const text = Buffer.from(line[1], 'base64url');
  const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: readFileSync(join(mac, 'update-key.txt'), 'utf8').trim() } });
  if (!verify(null, Buffer.concat([Buffer.from(FOR), text]), key, Buffer.from(line[2], 'base64url'))) stop('the signature does not hold');
  const said = JSON.parse(text), files = sums(arg, folder);
  if (said.version !== arg || PLATFORMS.some((p) => said.files[p] !== files[p])) stop('the signature is for other files');
  console.log(`${arg}: both files are the signed ones`);
} else stop('usage: sign-release.mjs sign <version> <folder> | check <version> <folder> <notes file> | key <file>');
