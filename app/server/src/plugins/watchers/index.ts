import { every } from '../../languages.ts';
import type { Settings, WatchId } from '@ws/shared';
import type { Plugin } from '../../core/plugins.ts';
import { tr } from '../../i18n.ts';
import { dispatchMessage, REQ, settingsChanged, TOPIC } from '../../core/contracts.ts';
import { body, str } from '../../core/http.ts';
import { config } from '../../config.ts';
import { checkConnectorsNow, checkNow, conversationsFor, dismissSignal, handText, restoreSignal, listChannelSignals, listSignals, routeSignals, startSignals, watchHealth, watchingChanged } from './watchers.ts';
import { checkUnwatched, listConnections, testConnection } from './connections.ts';
import { listWatches } from './watches.ts';
import { appOf, apps, watchIds } from '../../core/connectorList.ts';
import { readBorrowed } from '../../core/borrowed.ts';
import { RECHECK_MS } from '../../signals/connectors.ts';
import { forget } from '../../core/appConnectors.ts';
import { connectBox, disconnectBox, isBox } from '../../core/mailbox.ts';
import { fillIn } from '../../core/filledIn.ts';
import { getSettings, setSettings } from '../../settings.ts';
import { logger } from '../../core/log.ts';

const log = logger('watchers');

/** The message watchers: what the connectors' plugins bring (core/connectorList.ts), looked at on a schedule (watchers.ts, hub.ts). */
export const watchersPlugin: Plugin = {
  id: 'watchers',
  core: true,
  name: every('common.messageWatcher'),
  description: every('index.looksAtSlackMail'),
  section: 'signals',
  paths: ['/api/signals'],
  start(ctx) {
    ctx.on(TOPIC.settingsChanged, (x) => { const { before, after } = x as { before: Settings; after: Settings }; watchingChanged(before, after); });
    ctx.handle(REQ.watchersRoute, (ids: string[]) => routeSignals(ids));
    ctx.handle(REQ.watchersCheck, (source?: WatchId) => checkNow(source));
    ctx.handle(REQ.watchersHealth, watchHealth);
    ctx.handle(REQ.watchersView, () => { const signals = listSignals(); return { signals, conversations: conversationsFor(signals), watch: watchHealth() }; });
    ctx.handle(REQ.watchersDismiss, (id: string, handed?: boolean) => dismissSignal(id, handed));
    ctx.post('/api/signals/:id/restore', async (req) => ({ ok: restoreSignal(decodeURIComponent((req.params as { id: string }).id)) }));
    // "Hand to LazyWhale" on a message: its text goes in as a quotation, not as the user's words, and only then is it off the page.
    ctx.post('/api/signals/:id/hand', async (req, reply) => {
      const id = decodeURIComponent((req.params as { id: string }).id);
      const text = handText(id);
      if (!text) return reply.code(404).send({ error: tr('index.emptyMessage') });
      await dispatchMessage(text);
      dismissSignal(id, true);
      return { ok: true };
    });
    ctx.post('/api/signals/:id/dismiss', async (req) => { dismissSignal(decodeURIComponent((req.params as { id: string }).id), body(req).handed === true); return { ok: true }; });
    // Check now: one watcher (or every one) looks at once; answers when the look is done, with every watcher's health.
    ctx.post('/api/signals/check', async (req, reply) => {
      const src = str(body(req).source);
      const ids = watchIds();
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
    // The Connectors page: every sign-in in one list, and a test that asks the app itself.
    ctx.get('/api/signals/connections', async () => {
      void checkUnwatched().catch((e: Error) => log.warn('connectors nobody watches:', e));
      return listConnections(watchHealth());
    });
    // Settings → Message watcher: what is looked at, and how often. The switches and intervals are settings (POST /api/settings).
    ctx.get('/api/signals/watches', async () => { void readBorrowed().catch((e: Error) => log.warn('apps of the accounts:', e)); return listWatches(watchHealth()); });
    ctx.post('/api/signals/connections/:id/test', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      if (!apps().some((a) => a.id === id)) return reply.code(404).send({ error: `No connector ${id}` });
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
    // What an app needs to know about the user (their Slack member ID); then it looks at once, if it is watched.
    ctx.post('/api/signals/connections/:id/setup', async (req, reply) => {
      const app = appOf((req.params as { id: string }).id);
      if (!app?.setup.length) return reply.code(404).send({ error: 'No such connector, or nothing to fill in' });
      const before = getSettings();
      try { fillIn(app, body(req)); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
      settingsChanged(before, getSettings());
      for (const p of app.parts) if (p.watch) void checkNow(p.id).catch(() => undefined);
      return { ok: true };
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
    // A source whose login ran out is not looked at; this notices a claude.ai connector that was signed in to again.
    ctx.every(RECHECK_MS, () => (watchHealth().some((h) => h.problem === 'sign-in') ? checkUnwatched() : undefined), RECHECK_MS);
  },
};
