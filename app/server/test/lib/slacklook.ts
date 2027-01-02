import type { LookResult, Json } from '@lazywhale/plugin-sdk';
import { look, type Raw, type State } from '../../../../plugins/slack/src/slack.ts';
import { lookChannels, type State as ChannelState } from '../../../../plugins/slack/src/channels.ts';
import type { SlackCall } from '../../../../plugins/slack/src/search.ts';
import { lookAt, setAppConnectors } from '../../src/core/appConnectors.ts';
import { kv } from '../../src/db.ts';
import { pluginCtx } from './pluginctx.ts';

/* The Slack plugin's own code in this process, called the way LazyWhale calls it. */
const given = (run: (a: { state: Json; others: { [id: string]: Json } }) => Promise<LookResult>) =>
  setAppConnectors({ plugin: () => ({ id: 'lazywhale.slack', on: true, connectors: ['slack', 'channels'] }), call: (_p, _id, a) => run(a as never) });

/** One look at Slack that finds `rows`, instead of asking Slack. */
export function pollSlack(rows: unknown[]) {
  given((a) => look(pluginCtx('slack'), a.state as State | null, undefined, rows as Raw[]));
  return lookAt('slack');
}
/** One look at the watched channels at `at` (seconds), with a stand-in for the Slack Web API. */
export function pollChannels(call: SlackCall, at: number) {
  given((a) => lookChannels(pluginCtx('slack'), a.state as ChannelState | null, undefined, a.others.slack as State | null, call, at));
  return lookAt('channels');
}
/** Where the look at Slack stands. */
export const slackState = () => kv.get<State>('connector.slack')!;
export const setSlackState = (s: Partial<State>) => kv.set('connector.slack', { seen: [], threads: {}, threadsAt: 0, sentTs: null, people: {}, ...kv.get<State>('connector.slack'), ...s });
