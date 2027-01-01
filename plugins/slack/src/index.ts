import { definePlugin } from '@lazywhale/plugin-sdk';
import { lookChannels, type State as Channels } from './channels.ts';
import { slackCall } from './search.ts';
import { look, type State as Slack } from './slack.ts';

/* Slack, in two looks that run on their own clocks: what is addressed to the user (slack.ts), and the channels they watch (channels.ts). */
export default definePlugin({
  activate(ctx) {
    const test = (id: 'slack' | 'channels') => async (signal: AbortSignal) => {
      const r = await slackCall(ctx, id)<{ user?: string; team?: string }>('auth.test', {}, signal);
      return { account: [r.user, r.team].filter(Boolean).join(' · ') || 'Slack' };
    };
    ctx.connectors.provide('slack', { test: test('slack'), look: (from, signal) => look(ctx, from as Slack | null, signal) });
    ctx.connectors.provide('channels', { test: test('channels'), look: (from, signal, others) => lookChannels(ctx, from as Channels | null, signal, others.slack as Slack | null) });
  },
});
