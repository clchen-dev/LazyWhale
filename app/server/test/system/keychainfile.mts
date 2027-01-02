// A LazyWhale with a Keychain file of its own (scripts/test-copy.sh) keeps the keys there, and the user's own Keychain
// list stays as it was. The file is made, used and deleted here. Run: npm test -- keychainfile
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const home = join(process.env.LAZYWHALE_DATA!, 'home'), file = join(home, 'keys.keychain-db');
const security = (args: string[], env = process.env) => execFileSync('/usr/bin/security', args, { encoding: 'utf8', env });
mkdirSync(home, { recursive: true });
const before = security(['list-keychains']);
// Another home folder: making a Keychain adds it to the list of the one it is made under.
const own = { ...process.env, HOME: home };
security(['create-keychain', '-p', 'test-copy', file], own);
security(['unlock-keychain', '-p', 'test-copy', file], own);
security(['set-keychain-settings', file], own);
process.env.LAZYWHALE_KEYCHAIN = file;
const { keychain } = await import('../../src/core/keychain.ts');
try {
  await keychain.set('api.trial', 'not a "real" key');
  assert.equal(await keychain.get('api.trial'), 'not a "real" key');
  assert.match(security(['dump-keychain', file]), /api\.trial/, 'it is in the file');
  await keychain.set('api.trial', 'another');
  assert.equal(await keychain.get('api.trial'), 'another', 'kept over the old one');
  await keychain.remove('api.trial');
  assert.equal(await keychain.get('api.trial'), null);
  assert.equal(security(['list-keychains']), before, "the user's own list is as it was");
} finally { security(['delete-keychain', file], own); }
console.log('all passed');
process.exit(0);
