import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Disposable, Program } from '@lazywhale/plugin-sdk';
import type { QwenInstall } from '@lazywhale/voice-contract';
import { cfg, ctx, dataDir, tr } from './host.ts';
import { qwenMissing } from './qwen.ts';

/*
 * LazyWhale gets the Qwen3-ASR recognizer by itself: the first recording with it picked, or picking it in Settings, runs
 * scripts/voice-qwen.sh in the background, and whisper does the recordings until it is there. One run at a time; after a
 * failure it waits RETRY_MS before it tries again by itself (Settings has a button for now). A stopped download goes on
 * from where it was, also after LazyWhale itself stopped.
 */

const RETRY_MS = 30 * 60_000;
/** The model's size, for the percentage: nearly all of the download. */
const MODEL_BYTES = 2.47e9;
/** The program that installs it; a test puts a stand-in here. */
export const installer = { script: () => join(ctx.config.get<string>('root'), 'scripts', 'voice-qwen.sh') };

let now: QwenInstall = { state: 'idle', percent: 0, error: null };
let failedAt = 0;
let child: Program | null = null;
let timer: Disposable | undefined;
export const qwenInstall = (): QwenInstall => now;

/** MLX runs on Apple silicon only; elsewhere whisper is the recognizer. */
export const qwenSupported = () => process.platform === 'darwin' && process.arch === 'arm64';
/** Whether LazyWhale can fetch it: not with voice input off, and not when your config names a Python or a model of its own. */
export const canInstallQwen = () => qwenSupported() && cfg().enabled && !cfg().qwenChosen;

async function bytesIn(dir: string): Promise<number> {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    // Blocks on disk, not the length: a file may get its full length before its content.
    if (e.isFile()) n += await stat(join(e.parentPath, e.name)).then((s) => s.blocks * 512, () => 0);
  }
  return n;
}

/** Starts the install when something is missing and none runs. `again`: you asked for it, so a recent failure does not hold it back. */
export function installQwen(again = false): void {
  if (child || !canInstallQwen() || !qwenMissing().length) return;
  if (!again && now.state === 'failed' && Date.now() - failedAt < RETRY_MS) return;
  now = { state: 'running', percent: 0, error: null };
  const c = ctx.programs.start('install', '/bin/bash', [installer.script()], { env: { LAZYWHALE_DATA: dataDir() } });
  child = c;
  const done = (error: string | null) => {
    if (child !== c) return;
    child = null;
    timer?.dispose();
    if (error) failedAt = Date.now();
    now = error ? { state: 'failed', percent: now.percent, error } : { state: 'idle', percent: 0, error: null };
    ctx.log.info(error ? `could not install Qwen3-ASR: ${error}` : 'Qwen3-ASR is installed');
    ctx.changed();
  };
  void c.ended.then((e) => done(e.code === 0 && !qwenMissing().length ? null : (e.error ?? e.said.split('\n').pop()!).slice(0, 200) || tr('theInstallStopped', { code: e.code })));
  timer = ctx.timers.every(2000, async () => {
    const n = await bytesIn(`${cfg().qwenModel}.part`);
    if (child === c) now = { ...now, percent: Math.max(now.percent, Math.min(99, Math.floor((n / MODEL_BYTES) * 100))) };
  });
  ctx.log.info('installing Qwen3-ASR');
}

/** The plugin stops, or whisper is picked: the download stops too, and goes on from there when it is wanted again. */
export function stopInstall() {
  const c = child;
  child = null;
  timer?.dispose();
  now = { state: 'idle', percent: 0, error: null };
  void c?.stop();
}
