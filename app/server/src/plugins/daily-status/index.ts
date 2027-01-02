import type { Plugin } from '../../core/plugins.ts';
import { str } from '../../core/http.ts';
import { tr } from '../../i18n.ts';
import { every } from '../../languages.ts';
import * as d from './dailyStatus.ts';

/** The Work stats tab's daily status: what got done each day, written by LazyWhale (dailyStatus.ts). */
export const dailyStatusPlugin: Plugin = {
  id: 'daily-status',
  retiring: true,
  name: every('common.dailyStatus'),
  description: every('index.writesWhatGotDone'),
  section: 'status',
  paths: ['/api/status/daily'],
  start(ctx) {
    // A page of days, the calendar's index, and writing a day on request (today so far or a past day).
    ctx.get('/api/status/daily', async (req) => {
      const q = req.query as { before?: string; limit?: string };
      const before = typeof q.before === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.before) ? q.before : undefined;
      return d.view(before, Math.min(30, Math.max(1, Number(q.limit) || 7)));
    });
    ctx.get('/api/status/daily/index', async () => ({ days: d.index() }));
    // Opening the tab refreshes today when it is out of date; Refresh (force) does it at once.
    ctx.post('/api/status/daily/today', async (req) => ({ started: d.refreshToday((req.body as { force?: unknown } | null)?.force === true) }));
    ctx.post('/api/status/daily/write', async (req, reply) => {
      if (d.isWriting()) return reply.code(409).send({ error: tr('index.alreadyWritingOne') });
      const date = str((req.body as { date?: unknown } | null)?.date) || d.dayOf(Date.now());
      void d.writeOnRequest(date).catch((err) => ctx.log.error(err));
      return { ok: true, date };
    });
    // The first day at once, yesterday's every morning at the set hour, missed days, and today every 30 minutes when something changed.
    ctx.every(60_000, () => d.tick(), 50_000);
  },
};
