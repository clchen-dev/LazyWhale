import { definePlugin } from '@lazywhale/plugin-sdk';

/**
 * Requests & feedback: the button at the foot of the left column and its page (app/web/src/routes/Feedback.tsx) are LazyWhale's own and
 * show while this plugin is on. Off, the main chat still takes such a request (app/server/src/feedback.ts). Nothing to run.
 */
export default definePlugin({ activate() { /* the manifest says it all */ } });
