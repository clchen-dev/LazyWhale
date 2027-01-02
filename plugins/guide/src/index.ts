import { definePlugin } from '@lazywhale/plugin-sdk';

/**
 * Setup guide: its page (app/web/src/routes/Guide.tsx) and what it looks at (app/server/src/core/guide.ts) are LazyWhale's own; the page
 * shows by itself on a new LazyWhale, and has its buttons in Settings, while this plugin is on. Nothing to run.
 */
export default definePlugin({ activate() { /* the manifest says it all */ } });
