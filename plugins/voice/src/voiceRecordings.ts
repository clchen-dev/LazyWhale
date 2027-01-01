import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { VoiceRecording } from '@lazywhale/voice-contract';
import { cfg, dataDir } from './host.ts';

/*
 * The last recordings of voice input, kept on this Mac (dataDir/voice/recordings, mode 600, never sent anywhere): the
 * audio as the page sent it, and beside it what came of it (what was heard, the cleaned-up text, or the error). A
 * recognition that failed (the server restarted, whisper crashed, a timeout) can run again from the saved audio, and
 * a result that never reached its box can still be copied. Only the newest `voice.keep` (20) are kept; 0 keeps none.
 */

const DIR = () => join(dataDir(), 'voice', 'recordings');
const ID = /^[0-9a-z]{8,12}-[0-9a-f]{6}$/;
const EXT: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };
export const extOf = (mime: string) => EXT[mime.split(';')[0]!.trim()] ?? 'webm';

const metaPath = (id: string) => join(DIR(), `${id}.json`);
const readMeta = (id: string): VoiceRecording | null => { try { return JSON.parse(readFileSync(metaPath(id), 'utf8')) as VoiceRecording; } catch { return null; } };

/** Saves a recording before anything is done with it; returns its id and the audio file. Ids sort by time. */
export function saveRecording(audio: Buffer, mime: string, task: string | null): { id: string; file: string } {
  mkdirSync(DIR(), { recursive: true, mode: 0o700 });
  const id = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const ext = extOf(mime);
  const file = join(DIR(), `${id}.${ext}`);
  writeFileSync(file, audio, { mode: 0o600 });
  writeFileSync(metaPath(id), JSON.stringify({ id, at: new Date().toISOString(), mime: mime.split(';')[0]!.trim() || 'audio/webm', ext, bytes: audio.length, task, raw: null, text: null, error: null, ms: null, tries: 0 } satisfies VoiceRecording), { mode: 0o600 });
  // At least this one stays until it is recognized (with voice.keep 0 it goes once its text is out).
  prune(Math.max(1, cfg().keep));
  return { id, file };
}

/** Records what came of a recording (the text heard, the cleaned-up text, or the error). */
export function noteRecording(id: string, patch: Partial<Pick<VoiceRecording, 'raw' | 'text' | 'edited' | 'error' | 'ms' | 'tries' | 'engine' | 'fallback'>>) {
  const m = ID.test(id) ? readMeta(id) : null;
  if (!m) return;
  writeFileSync(metaPath(id), JSON.stringify({ ...m, ...patch }), { mode: 0o600 });
}

/** The saved audio of a recording, or null (unknown id, or not kept). */
export function recordingFile(id: string): { file: string; mime: string; meta: VoiceRecording } | null {
  if (!ID.test(id)) return null;
  const m = readMeta(id);
  if (!m) return null;
  const file = join(DIR(), `${id}.${m.ext}`);
  return existsSync(file) ? { file, mime: m.mime, meta: m } : null;
}

/** Newest first. */
export function listRecordings(): VoiceRecording[] {
  let names: string[] = [];
  try { names = readdirSync(DIR()); } catch { return []; }
  return names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter((id) => ID.test(id)).sort().reverse()
    .map((id) => readMeta(id)).filter((m): m is VoiceRecording => !!m);
}

/** Drops all but the newest `voice.keep` recordings (audio and record). */
export function prune(keep = cfg().keep) {
  let names: string[] = [];
  try { names = readdirSync(DIR()); } catch { return; }
  const ids = [...new Set(names.map((n) => n.replace(/\.[a-z0-9]+$/, '')).filter((id) => ID.test(id)))].sort().reverse();
  for (const id of ids.slice(Math.max(0, keep))) for (const n of names) if (n.startsWith(`${id}.`)) rmSync(join(DIR(), n), { force: true });
}

/** With `voice.keep` 0 nothing stays: the audio and its record go as soon as the text is out (a failed one stays until the next recording, for Retry). */
export function forgetIfNotKept(id: string) {
  if (cfg().keep > 0) return;
  for (const n of (() => { try { return readdirSync(DIR()); } catch { return []; } })()) if (n.startsWith(`${id}.`)) rmSync(join(DIR(), n), { force: true });
}
