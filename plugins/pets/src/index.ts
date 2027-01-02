import { definePlugin, PluginError } from '@lazywhale/plugin-sdk';
import { checkSpin, desktopPetState, reconcile, retry, stop } from './desktopPet.ts';
import { use } from './host.ts';
import { frame, list } from './pets.ts';

/** LazyWhale as a small character, in the page or on the desktop (pets.ts, desktopPet.ts, docs/PETS.md). */
export default definePlugin({
  activate(ctx) {
    use(ctx);
    ctx.commands.handle('view', () => ({ ...list(), desktop: desktopPetState() }));
    ctx.commands.handle<{ pet?: unknown; file?: unknown }>('frame', (a) => {
      const f = frame(a.pet, a.file);
      if (!f) throw new PluginError('no such frame', 404);
      return f;
    });
    // Try again after the desktop window kept stopping (Settings → Pets).
    ctx.commands.handle('retry', () => retry());
    // The window follows the settings: checked every 5 s, and at once when they change (on, off, page or desktop).
    // It is ended when the plugin is turned off, not when LazyWhale or the plugin starts again: the next start adopts it.
    ctx.schedules.handle('window', () => { reconcile(); });
    ctx.on('settings', () => { reconcile(); });
    // A window stuck at full CPU (its renderer and GPU spinning) is ended, and the check above starts a fresh one.
    ctx.schedules.handle('spin', async () => { await checkSpin(); });
  },
  deactivate(why) { if (why === 'off') stop(); },
});
