/*
 * The connections panel's two levels (app/web/src/lib/connections.ts): the flat list of checks as services with their own
 * checks under them. Reads and writes nothing.
 * 1. Services in a fixed order, the service's own check on its row, the others under it.
 * 2. Trouble under a service shows on the service; "not confirmed" too, unless something is bad.
 * 3. A service without a check of its own (Atlassian read with an API token) still groups what is under it.
 * 4. A check that names no service stands alone, last; no check is lost.
 *
 *   npx tsx app/web/test/connections.mts
 */
import assert from 'node:assert/strict';
import type { Connection, Health } from '@ws/shared';
import { groupConnections } from '../src/lib/connections.ts';

const step = (s: string) => console.log(`ok  ${s}`);
const c = (name: string, of?: string, own = false, state: Health['state'] = 'ok'): Connection => ({ name, of, own, health: { state, text: '' } });
const list = [c('Workspace repo', 'github'), c('GitHub', 'github', true), c('Slack connector', 'slack', true), c('Gmail connector', 'gmail', true),
  c('Slack · Messages', 'slack'), c('Gmail messages', 'gmail'), c('GitHub messages', 'github'), c('Jira messages', 'atlassian'), c('Confluence messages', 'atlassian'), c('Slack · Channel messages', 'slack')];
const shape = (l: Connection[]) => groupConnections(l).map((g) => [g.name, g.own?.name ?? null, g.items.map((i) => i.name)]);

assert.deepEqual(shape(list), [
  ['GitHub', 'GitHub', ['Workspace repo', 'GitHub messages']],
  ['Slack', 'Slack connector', ['Slack · Messages', 'Slack · Channel messages']],
  ['Gmail', 'Gmail connector', ['Gmail messages']],
  ['Atlassian', null, ['Jira messages', 'Confluence messages']],
]);
assert.ok(groupConnections(list).every((g) => g.state === 'ok'));
step('services in order, each with its checks; Atlassian without a check of its own');

assert.deepEqual(shape([c('Claude service', 'ai'), c('GitHub', 'github', true), c('Internet', 'network', true)]), [['Internet', 'Internet', []], ['AI services', null, ['Claude service']], ['GitHub', 'GitHub', []]]);
step('the internet first, then the AI services');

const slack = (own: Health['state'], item: Health['state']) => groupConnections([c('Slack connector', 'slack', true, own), c('Slack · Messages', 'slack', false, item)])[0]!.state;
assert.equal(slack('ok', 'bad'), 'bad');
assert.equal(slack('bad', 'ok'), 'bad');
assert.equal(slack('ok', 'unknown'), 'unknown');
assert.equal(slack('unknown', 'bad'), 'bad');
step('trouble under a service shows on the service');

assert.deepEqual(shape([c('Message watchers', undefined, false, 'bad'), c('Old row')]), [['Message watchers', 'Message watchers', []], ['Old row', 'Old row', []]]);
assert.equal(groupConnections([c('Message watchers', undefined, false, 'bad')])[0]!.state, 'bad');
assert.deepEqual(groupConnections([]), []);
step('a check without a service stands alone; none is lost');
