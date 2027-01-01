import { readFileSync } from 'node:fs';
import { definePlugin, PluginError, type FileIn } from '@lazywhale/plugin-sdk';
import type { DictEntry, VoiceEngine } from '@lazywhale/voice-contract';
import { L, onTask, use } from './host.ts';
import * as voice from './voice.ts';
import * as dict from './voiceDict.ts';
import * as rec from './voiceRecordings.ts';
import { releaseQwen, stopQwen } from './qwen.ts';
import { installQwen, qwenInstall, stopInstall } from './qwenInstall.ts';

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const which = (a: Args) => (a.which === 'draft' ? 'draft' : 'active');
/** The page gets the id of the recording that was kept, for Retry. */
const naming = (e: Error & { recordingId?: string }): never => { throw new PluginError(e.message, 400, e.recordingId ? { id: e.recordingId } : undefined); };

/** Voice input: recognizing speech, polishing the words, the dictionary of names, the kept recordings (voice*.ts). */
export default definePlugin({
  activate(ctx) {
    use(ctx);
    const on = ctx.commands.handle;
    on('status', () => voice.voiceStatus());
    // A recording started: the recognizer loads its model while you talk, or LazyWhale starts to download it.
    on('warm', () => { voice.warmUp(); return { ok: true, install: qwenInstall() }; });
    // Download Qwen3-ASR now (Settings), also right after a failure.
    on('installQwen', () => { installQwen(true); return qwenInstall(); });
    // Picked in Settings: get it now, not at the next recording. Whisper picked: no download, and its memory back.
    let engine = ctx.settings.get<VoiceEngine>('voiceEngine');
    ctx.on('settings', () => {
      const before = engine;
      engine = ctx.settings.get<VoiceEngine>('voiceEngine');
      if (before === engine) return;
      if (engine === 'qwen') installQwen(true); else { stopInstall(); releaseQwen(); }
    });

    // The voice dictionary: its state, its entries (the draft or the list in use), building a new draft, saving after review.
    on('dictionary', () => dict.dictStatus());
    on<Args>('entries', (a) => dict.dictEntries(which(a)));
    on('build', () => {
      if (dict.dictStatus().build.state === 'running') throw new PluginError(L('正在建立中', 'A build is already running'), 409);
      void dict.buildDraft().then(() => ctx.changed());
      return { ok: true };
    });
    // star / unstar: the terms whose star the user changed (never the whole set, so a review that did not show a star cannot drop it).
    on<Args>('save', (a) => {
      const lists = [a.drop ?? [], a.add ?? [], a.star ?? [], a.unstar ?? []];
      if (!lists.every(Array.isArray)) throw new PluginError('drop, add, star and unstar must be lists');
      const [drop, add, star, unstar] = lists as unknown[][];
      const r = dict.saveReviewed(which(a), drop!.map(String), add as Partial<DictEntry>[], star!.map(String), unstar!.map(String));
      if (!r.ok) throw new PluginError(r.error ?? 'not saved');
      return r;
    });

    on<FileIn>('transcribe', async (f, { signal }) => {
      if (f.bytes < 200) throw new PluginError(L('没有收到录音', 'No recording received'));
      const audio = readFileSync(f.file);
      return voice.transcribe(audio, f.type, await onTask(f.query.task), signal).catch(naming);
    });
    on<Args>('polish', async (a, { signal }) => {
      const text = str(a.text).trim();
      if (!text) throw new PluginError(L('没有需要优化的文字', 'No text to polish'));
      return voice.polish(text, await onTask(a.task), a.target === 'terminal' || a.target === 'draft' ? a.target : 'chat', signal, str(a.id) || undefined);
    });
    // The recordings kept on this Mac: the list, one's audio (to play it), and recognizing one again.
    on('recordings', () => rec.listRecordings());
    on<Args>('audio', (a) => {
      const r = rec.recordingFile(str(a.id));
      if (!r) throw new PluginError(L('这段录音已不存在', 'That recording is no longer kept'), 404);
      return { file: r.file, type: r.mime };
    });
    // You inserted your own correction of the text: kept, and the dictionary learns the mishearing it fixed.
    on<Args>('edited', (a) => voice.noteEdited(str(a.id), str(a.text), str(a.shown) || undefined));
    on<Args>('retry', async (a, { signal }) => voice.retranscribe(str(a.id), await onTask(a.task), signal).catch(naming));
  },
  deactivate() { stopQwen(); stopInstall(); },
});
