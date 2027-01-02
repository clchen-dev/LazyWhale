import type { Plugin } from '../core/plugins.ts';
import { dispatcherPlugin } from './dispatcher/index.ts';
import { watchersPlugin } from './watchers/index.ts';
import { dailyStatusPlugin } from './daily-status/index.ts';
import { heavyPlugin } from './heavy/index.ts';

/*
 * The built-in plugins, in start order (docs/PLUGINS.md). This is the only file that names them, and only the entry
 * point (app/server/src/index.ts) reads it. No new plugin comes here: it goes in plugins/<name>/ at the top of the repo and
 * runs in the extension host (docs/PLUGIN-SPEC.md). These are moved there one by one, or removed.
 */
export const BUILT_IN: Plugin[] = [dispatcherPlugin, watchersPlugin, dailyStatusPlugin, heavyPlugin];
