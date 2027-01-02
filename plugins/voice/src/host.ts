import type { PluginContext, TaskAbout } from '@lazywhale/plugin-sdk';

/** What LazyWhale gives the plugin, for its modules; set when it starts. */
export let ctx: PluginContext;
export const use = (c: PluginContext) => { ctx = c; };
export const tr: PluginContext['tr'] = (key, values) => ctx.tr(key, values);

/** The part `voice` of the configuration (docs/CONFIG.md). */
export interface VoiceConfig {
  enabled: boolean; whisper: string; ffmpeg: string; model: string; modelChosen: boolean; vadModel: string;
  qwenChosen: boolean; qwenPython: string; qwenModel: string; lang: string; polishModel: string; vocabulary: string[]; keep: number;
}
export const cfg = () => ctx.config.get<VoiceConfig>('voice');
/** The language spoken: what Settings says; Automatic there is the config file's `voice.lang`, and without one it is detected per recording. */
export const spoken = () => { const l = ctx.settings.get<string>('lang'); return l && l !== 'auto' ? l : cfg().lang; };
/** Chinese with English terms in it: chosen so, or the page's language where nothing was chosen. It decides what the recognizers are told to expect. */
export const chinese = () => { const l = spoken(); return (l && l !== 'auto' ? l : ctx.env.lang).startsWith('zh'); };
/** The recordings, the dictionary and the models stay where they were before this was a plugin of its own, in LazyWhale's data folder. */
export const dataDir = () => ctx.config.get<string>('dataDir');

/** The task a recording belongs to, with what the recognizer needs to know about it. */
export interface On extends TaskAbout { id: string }
export async function onTask(id: unknown): Promise<On | null> {
  const t = typeof id === 'string' ? id.trim() : '';
  const about = t ? await ctx.tasks.about(t) : null;
  return about && { id: t, ...about };
}
