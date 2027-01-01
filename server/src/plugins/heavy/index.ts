import type { Plugin } from '../../core/plugins.ts';
import * as lazywhale from '../../config.ts';
import { addRule } from '../../gate.ts';
import { REQ } from '../../core/contracts.ts';
import { line, poll, refusal, view } from './heavy.ts';

let offRule: (() => void) | null = null;

/** Builds and test runs take turns: the gate sends them through scripts/lazywhale-heavy, and a run that ended wakes its session (heavy.ts). */
export const heavyPlugin: Plugin = {
  id: 'heavy',
  retiring: true,
  name: { en: 'Heavy runs', zh: '本地编译和测试排队' },
  description: {
    en: 'Builds and test runs that task sessions start take turns (the "heavy runs at once" setting), so several tasks do not compile and test at the same moment.',
    zh: '任务会话启动的编译和测试会排队执行（见设置中的「本地编译和测试最多同时运行」），避免多个任务同时编译和测试。',
  },
  paths: ['/api/heavy'],
  start(ctx) {
    ctx.get('/api/heavy', async () => view());
    // The core asks who waits in the line (a session holding a place is not put to sleep) through the bus.
    ctx.handle(REQ.heavyLine, () => line());
    // Only a task's own session is sent to the line: a hands-on shell of yours is not.
    if (!lazywhale.config.observe) offRule = addRule('heavy', ({ shell, task }) => (shell && task ? refusal(shell, task) : null));
    ctx.every(10_000, () => poll(), 2000);
  },
  stop() { offRule?.(); offRule = null; },
};
