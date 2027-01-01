import type { PluginContext } from '@lazywhale/plugin-sdk';

/** What LazyWhale gives the plugin, for its modules; set when it starts. */
export let ctx: PluginContext;
export const use = (c: PluginContext) => { ctx = c; };
