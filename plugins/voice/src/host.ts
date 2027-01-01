import type { PluginContext, TaskAbout } from '@lazywhale/plugin-sdk';

/** What LazyWhale gives the plugin, for its modules; set when it starts. */
export let ctx: PluginContext;
export const use = (c: PluginContext) => { ctx = c; };
export const L = (zh: string, en: string) => ctx.l(zh, en);

/** The part `voice` of the configuration (docs/CONFIG.md). */
export interface VoiceConfig {
  enabled: boolean; whisper: string; ffmpeg: string; model: string; modelChosen: boolean; vadModel: string;
  qwenChosen: boolean; qwenPython: string; qwenModel: string; lang: string; polishModel: string; vocabulary: string[]; keep: number;
}
export const cfg = () => ctx.config.get<VoiceConfig>('voice');
/** The recordings, the dictionary and the models stay where they were before this was a plugin of its own, in LazyWhale's data folder. */
export const dataDir = () => ctx.config.get<string>('dataDir');

/** The task a recording belongs to, with what the recognizer needs to know about it. */
export interface On extends TaskAbout { id: string }
export async function onTask(id: unknown): Promise<On | null> {
  const t = typeof id === 'string' ? id.trim() : '';
  const about = t ? await ctx.tasks.about(t) : null;
  return about && { id: t, ...about };
}
