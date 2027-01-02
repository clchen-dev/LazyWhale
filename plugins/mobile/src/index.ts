import { definePlugin } from '@lazywhale/plugin-sdk';

/**
 * LazyWhale's page for phones. The page itself is LazyWhale's own (app/web/src/phone): while this plugin is on, a phone gets
 * it at the same address a computer gets the full page (app/server/src/core/device.ts). It has nothing to run.
 */
export default definePlugin({ activate() { /* the manifest says it all */ } });
