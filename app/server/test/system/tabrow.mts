// The task's tabs (web/src/components/TabRow.tsx): none is ever out of reach, and the open one is always in the row.
import assert from 'node:assert/strict';
import { shownTabs } from '../../../web/src/components/TabRow.tsx';

const items = ['talk', 'now', 'decide', 'actions', 'timeline', 'resources'].map((key) => ({ key })), widths = [100, 80, 65, 70, 75, 90], MORE = 60;
const keys = (l: { key: string }[]) => l.map((x) => x.key).join();
assert.equal(keys(shownTabs(items, 'talk', widths, 480, MORE).row), keys(items), 'all of them, when they fit exactly');
assert.equal(shownTabs(items, 'talk', widths, 480, MORE).rest.length, 0);
for (let room = 120; room <= 600; room++) for (const on of items) {
  const { row, rest } = shownTabs(items, on.key, widths, room, MORE);
  assert.equal(row.length + rest.length, items.length, 'each is in the row or in the menu');
  assert.ok(row.includes(on), 'the open one is in the row');
  assert.equal(keys(row), keys(items.filter((x) => row.includes(x))), 'in their order');
  const used = row.reduce((a, x) => a + widths[items.indexOf(x)]!, rest.length ? MORE : 0);
  if (room >= 160) assert.ok(used <= room, `${used} in ${room}`);
}
assert.equal(keys(shownTabs(items, 'resources', widths, 320, MORE).row), 'talk,resources', 'one from the menu takes its place in the row');
console.log('ok');
