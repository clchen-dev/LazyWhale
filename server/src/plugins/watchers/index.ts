import { SIGNAL_SOURCES, type WatchId } from '@ws/shared';
import type { Plugin } from '../../core/plugins.ts';
import { REQ } from '../../core/contracts.ts';
import { body, str } from '../../core/http.ts';
import { config } from '../../config.ts';
import { checkConnectorsNow, checkNow, conversationsFor, dismissSignal, restoreSignal, listChannelSignals, listSignals, routeSignals, startSignals, watchHealth } from './watchers.ts';
import { isApp, listConnections, testConnection } from './connections.ts';
import { forget } from '../../core/appConnectors.ts';
import { connectBox, disconnectBox, isBox } from '../../core/mailbox.ts';
import { setSettings } from '../../settings.ts';

/** The message watchers: Slack, Gmail, Jira, GitHub and Confluence, looked at on a schedule (watchers.ts, hub.ts). */
export const watchersPlugin: Plugin = {
  id: 'watchers',
  core: true,
  name: { en: 'Messages', zh: '消息' },
  description: { en: 'Looks at Slack, mail, Jira, GitHub and Confluence on a schedule and brings in what needs you. Checks at start and once a day that the claude.ai connectors it reads through are set up.', zh: '定时查看 Slack、邮件、Jira、GitHub 和 Confluence，把需要你处理的消息带进来。启动时和每天会检查一次所需的 claude.ai 连接器是否已连接。' },
  section: 'signals',
  paths: ['/api/signals'],
  start(ctx) {
    ctx.handle(REQ.watchersRoute, (ids: string[]) => routeSignals(ids));
    ctx.handle(REQ.watchersCheck, (source?: WatchId) => checkNow(source));
    ctx.handle(REQ.watchersHealth, watchHealth);
    ctx.handle(REQ.watchersView, () => { const signals = listSignals(); return { signals, conversations: conversationsFor(signals), watch: watchHealth() }; });
    ctx.handle(REQ.watchersDismiss, (id: string, handed?: boolean) => dismissSignal(id, handed));
    ctx.post('/api/signals/:id/restore', async (req) => ({ ok: restoreSignal(decodeURIComponent((req.params as { id: string }).id)) }));
    ctx.post('/api/signals/:id/dismiss', async (req) => { dismissSignal(decodeURIComponent((req.params as { id: string }).id), body(req).handed === true); return { ok: true }; });
    // Check now: one watcher (or every one) looks at once; answers when the look is done, with every watcher's health.
    ctx.post('/api/signals/check', async (req, reply) => {
      const src = str(body(req).source);
      const ids = [...SIGNAL_SOURCES, 'channels'];
      if (src && !ids.includes(src)) return reply.code(400).send({ error: ids.join(', ') });
      await checkNow((src || undefined) as WatchId | undefined);
      return { ok: true, watch: watchHealth() };
    });
    ctx.get('/api/signals/health', async () => watchHealth());
    // The messages of watched channels (signals.slackChannels): not in the page snapshot, asked for when shown.
    ctx.get('/api/signals/channels', async (req) => {
      const signals = listChannelSignals(str((req.query as { category?: string }).category) || undefined);
      return { signals, conversations: conversationsFor(signals), channels: config.signals.slackChannels };
    });
    // The connector check: which claude.ai connectors the sources read through, and whether each is set up.
    ctx.post('/api/signals/connectors/check', async () => ({ ok: true, connectors: await checkConnectorsNow(), watch: watchHealth() }));
    // The Connections page: every app in one list, and a test that asks the app itself.
    ctx.get('/api/signals/connections', async () => listConnections(watchHealth()));
    ctx.post('/api/signals/connections/:id/test', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      if (!isApp(id)) return reply.code(404).send({ error: `No connection ${id}` });
      return testConnection(id);
    });
    // A mailbox the user connects on the page: the address and the code are tried first and kept only when they work.
    ctx.post('/api/signals/connections/:id/connect', async (req, reply) => {
      const id = (req.params as { id: string }).id, b = body(req);
      if (!isBox(id)) return reply.code(404).send({ error: `No mailbox ${id}` });
      try {
        const { address, changed } = await connectBox(id, str(b.address) ?? '', str(b.code) ?? '');
        if (changed) forget(id);
        setSettings({ channels: { [id]: true } });
        // The first look may take a while: the row shows it.
        void checkNow(id).catch(() => undefined);
        return { ok: true, account: address };
      } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    });
    ctx.post('/api/signals/connections/:id/disconnect', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      if (!isBox(id)) return reply.code(404).send({ error: `No mailbox ${id}` });
      await disconnectBox(id);
      forget(id);
      return { ok: true };
    });
    ctx.after(0, startSignals);
    ctx.every(config.signals.connectorCheckHours * 3_600_000, () => checkConnectorsNow(), 3000);
  },
};
