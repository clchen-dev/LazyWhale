// What you typed or clicked away is not lost: text on its way to the chat, forms, cards that come back; and the input method's Enter does not send.
import assert from 'node:assert/strict';

const box = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const g = globalThis as unknown as Record<string, unknown>;
const local = box(), session = box();
for (const [k, v] of Object.entries({ localStorage: local, sessionStorage: session, window: { addEventListener() {} } })) Object.defineProperty(g, k, { value: v, configurable: true });
session.setItem('lazywhale.sending', JSON.stringify([{ id: 1, key: 'session:M-1', text: 'first' }, { id: 2, key: 'session:M-1', text: 'second' }]));
local.setItem('lazywhale.drafts', JSON.stringify({ 'session:M-1': { text: 'typed since', at: Date.now() } }));

const d = await import('../src/lib/drafts.ts');
assert.equal(d.getDraft('session:M-1'), 'first\nsecond\ntyped since', 'a page that loads before they arrived puts them back, in order');
assert.equal(session.getItem('lazywhale.sending'), null);
const one = d.sending('chat:lazywhale', 'hello'), two = d.sending('chat:lazywhale', 'again');
one();
assert.match(session.getItem('lazywhale.sending')!, /again/);
assert.doesNotMatch(session.getItem('lazywhale.sending')!, /hello/);
two();
assert.equal(session.getItem('lazywhale.sending'), null, 'arrived: nothing is kept');
d.setDraft('memory:1:x', JSON.stringify({ b: 'two\nlines "quoted"' }));
assert.ok(d.isKept('two\nlines "quoted"'), "a form's text survives a reload");
assert.ok(!d.isKept('something else'));

const store = await import('../src/store.ts');
store.hideItem('plan:P-1'); store.hideItem('signal:s1');
const look = () => [...store.hiddenNow()];
store.keepHidden((id) => id === 'plan:P-1');
assert.deepEqual(look(), ['plan:P-1'], 'still listed: still hidden');
store.keepHidden(() => false);
assert.deepEqual(look(), [], 'gone from the list: shown when it comes back');

const { composing } = await import('../src/lib/composing.ts');
assert.ok(composing({ isComposing: false, keyCode: 229 }), "WebKit's Enter on a candidate");
assert.ok(composing({ isComposing: true, keyCode: 13 }));
assert.ok(!composing({ isComposing: false, keyCode: 13 }));
console.log('ok  nothing typed is lost');
