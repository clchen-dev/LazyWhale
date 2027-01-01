import type { Plugin } from '../../core/plugins.ts';
import { REQ } from '../../core/contracts.ts';
import { body, str } from '../../core/http.ts';
import { L } from '../../i18n.ts';
import { classifySignals, dispatch, nameBlank, retitle } from './dispatcher.ts';

/** LazyWhale itself: decides what each chat message, and each group of new messages, means (dispatcher.ts). */
export const dispatcherPlugin: Plugin = {
  id: 'dispatcher',
  name: { en: 'LazyWhale chat', zh: 'LazyWhale 对话' },
  description: { en: 'Decides what each chat message and each new message means: a new task, a message for a task, a close, an answer.', zh: '决定每条对话和新消息如何处理：新建任务、转给某个任务、关闭任务，或直接回答。' },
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
      if (!text) return reply.code(400).send({ error: L('消息为空', 'Empty message') });
      return dispatch(text, (req.params as { id: string }).id);
    });
    ctx.post('/api/dispatch', async (req, reply) => {
      const text = str(body(req).text)?.trim();
      if (!text) return reply.code(400).send({ error: L('消息为空', 'Empty message') });
      return dispatch(text);
    });
  },
};
