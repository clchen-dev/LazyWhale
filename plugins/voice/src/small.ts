import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir, tr } from './host.ts';
import { run } from './run.ts';

/*
 * The recognizer that comes with LazyWhale: TinyASR, 52 MB with its model for Chinese and English (scripts/voice-small.sh makes it,
 * small/hear.c is its program). It loads in 0.2 s, so it starts for each recording and holds no memory in between.
 */

/** Where it is: in the plugin's own folder, as in the Mac app; or in the data folder. */
export const places = { all: () => [fileURLToPath(new URL('../small/built', import.meta.url)), join(dataDir(), 'voice-small')] };
const dir = () => places.all().find((d) => ['hear', 'zh.tzf', 'vad.onnx'].every((f) => existsSync(join(d, f)))) ?? null;
export const smallReady = () => process.platform === 'darwin' && dir() !== null;

interface Word { text: string; join?: boolean }

/** What it heard. `words`: names to expect, which it spells as they are given. */
export async function smallHear(wav: string, words: string, o: { signal?: AbortSignal }): Promise<string> {
  const d = dir()!;
  const r = await run(join(d, 'hear'), [join(d, 'zh.tzf'), join(d, 'vad.onnx'), 'zh-Hans', words, wav], { timeoutMs: 180_000, signal: o.signal });
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop()!.slice(0, 200) || tr('theRecognizerStopped', { code: r.code }));
  return r.stdout.split('\n').filter((l) => l.startsWith('[')).flatMap((l) => JSON.parse(l) as Word[]).map((w) => (w.join ? '' : ' ') + w.text).join('').trim();
}
