import assert from 'node:assert/strict';
import { permission } from '../src/lib/microphone.ts';

const settings = async () => { assert.fail('never open settings automatically'); };
assert.equal(await permission(), 'web');
assert.equal(await permission({ settings }), 'web');
let calls = 0;
for (const state of ['granted', 'denied', 'restricted'] as const) {
  assert.equal(await permission({ settings, ask: async () => { calls++; return state; } }), state);
}
assert.equal(calls, 3);
assert.equal(await permission({ settings, ask: async () => { throw new Error(); } }), 'unavailable');
