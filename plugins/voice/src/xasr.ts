import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ctx, dataDir, tr } from './host.ts';
import { installer } from './modelInstall.ts';
import { run } from './run.ts';

/*
 * X-ASR, a recognizer for Chinese and English of 210 MB, on sherpa-onnx's own program. It has no word list. Its model loads in
 * about a second, so it starts for each recording and holds no memory in between. scripts/voice-xasr.sh gets it.
 */

const dir = () => join(dataDir(), 'models', 'x-asr-zh-en');
const FILES = ['bin/sherpa-onnx-offline', 'lib/libonnxruntime.dylib', 'encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'];
/** The program that installs it; a test puts a stand-in here. */
export const script = { path: () => join(ctx.config.get<string>('root'), 'scripts', 'voice-xasr.sh') };

export const xasrSupported = () => process.platform === 'darwin';
/** What is still missing before it can run; empty when it is ready. */
export const xasrMissing = () => (FILES.every((f) => existsSync(join(dir(), f))) ? [] : [tr('itsFolder', { dir: dir() })]);
export const xasrInstaller = installer({
  name: 'X-ASR', program: 'installXasr', script: () => script.path(), part: () => `${dir()}.part`, bytes: 168e6, can: xasrSupported, missing: xasrMissing,
});

/** What it heard in each of these recordings, in their order. */
export async function xasrHear(wavs: string[], o: { signal?: AbortSignal }): Promise<string[]> {
  const d = dir();
  const r = await run(join(d, 'bin', 'sherpa-onnx-offline'), [
    `--tokens=${join(d, 'tokens.txt')}`, `--encoder=${join(d, 'encoder.onnx')}`, `--decoder=${join(d, 'decoder.onnx')}`, `--joiner=${join(d, 'joiner.onnx')}`,
    '--num-threads=4', ...wavs,
  ], { timeoutMs: 180_000, signal: o.signal });
  // One line of JSON for each recording; everything else it says goes to the other output.
  const heard = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => String((JSON.parse(l) as { text?: unknown }).text ?? ''));
  if (r.code !== 0 || heard.length !== wavs.length) throw new Error(r.stderr.trim().split('\n').pop()!.slice(0, 200) || tr('theRecognizerStopped', { code: r.code }));
  return heard;
}
