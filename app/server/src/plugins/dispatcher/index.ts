import type { Plugin } from '../../core/plugins.ts';
import { REQ } from '../../core/contracts.ts';
import { body, str } from '../../core/http.ts';
import { tr } from '../../i18n.ts';
import { every } from '../../languages.ts';
import { classifySignals, dispatch, nameBlank, retitle } from './dispatcher.ts';

/** LazyWhale itself: decides what each chat message, and each group of new messages, means (dispatcher.ts). */
export const dispatcherPlugin: Plugin = {
  id: 'dispatcher',
  name: every('index.lazywhaleChat'),
  description: every('index.decidesWhatEachChat'),
  core: true,
  section: 'dispatch',
  start(ctx) {
    ctx.handle(REQ.dispatchMessage, dispatch);
    ctx.handle(REQ.dispatchRetitle, retitle);
    ctx.handle(REQ.dispatchNameBlank, nameBlank);
    ctx.handle(REQ.dispatchClassify, classifySignals);
    // A task page's chat is LazyWhale too, looking at that task.
    ctx.post('/api/tasks/:id/chat', async (req, reply) => {
      const text = String((body(req) as { text?: string }).text ?? '').trim();
      if (!text) return reply.code(400).send({ error: tr('index.emptyMessage') });
      return dispatch(text, (req.params as { id: string }).id);
    });
    ctx.post('/api/dispatch', async (req, reply) => {
      const text = str(body(req).text)?.trim();
      if (!text) return reply.code(400).send({ error: tr('index.emptyMessage') });
      return dispatch(text, null, body(req).as === 'automation' ? 'automation' : null);
    });
  },
};
