import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Disposable, Program } from '@lazywhale/plugin-sdk';
import type { ModelInstall } from '@lazywhale/voice-contract';
import { cfg, ctx, dataDir, tr } from './host.ts';

/*
 * LazyWhale gets a recognizer by itself: picking it in Settings, or the first recording with it picked, runs its script in the
 * background, and another one does the recordings until it is there. One run at a time; after a failure it waits
 * RETRY_MS before it tries again by itself (Settings has a button for now). A stopped download goes on from where it was,
 * also after LazyWhale itself stopped.
 */

const RETRY_MS = 30 * 60_000;

async function bytesIn(dir: string): Promise<number> {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    // Blocks on disk, not the length: a file may get its full length before its content.
    if (e.isFile()) n += await stat(join(e.parentPath, e.name)).then((s) => s.blocks * 512, () => 0);
  }
  return n;
}

export interface Installer {
  /** How it goes. */
  now(): ModelInstall;
  /** Whether LazyWhale can fetch it on this Mac. */
  can(): boolean;
  /** Starts it when something is missing and none runs. `again`: you asked for it, so a recent failure does not hold it back. */
  start(again?: boolean): void;
  /** The plugin stops, or another recognizer is picked: the download stops too, and goes on from there when it is wanted again. */
  stop(): void;
}

/** `program`: its name among the plugin's programs. `part`: the folder it downloads into, and `bytes` what will be in there, for the percentage. */
export function installer(o: { name: string; program: string; script: () => string; part: () => string; bytes: number; can: () => boolean; missing: () => string[] }): Installer {
  let now: ModelInstall = { state: 'idle', percent: 0, error: null };
  let failedAt = 0;
  let child: Program | null = null;
  let timer: Disposable | undefined;
  const can = () => cfg().enabled && o.can();
  return {
    now: () => now,
    can,
    start(again = false) {
      if (child || !can() || !o.missing().length) return;
      if (!again && now.state === 'failed' && Date.now() - failedAt < RETRY_MS) return;
      now = { state: 'running', percent: 0, error: null };
      const c = ctx.programs.start(o.program, '/bin/bash', [o.script()], { env: { LAZYWHALE_DATA: dataDir() } });
      child = c;
      const done = (error: string | null) => {
        if (child !== c) return;
        child = null;
        timer?.dispose();
        if (error) failedAt = Date.now();
        now = error ? { state: 'failed', percent: now.percent, error } : { state: 'idle', percent: 0, error: null };
        ctx.log.info(error ? `could not install ${o.name}: ${error}` : `${o.name} is installed`);
        ctx.changed();
      };
      void c.ended.then((e) => done(e.code === 0 && !o.missing().length ? null : (e.error ?? e.said.split('\n').pop()!).slice(0, 200) || tr('theInstallStopped', { code: e.code })));
      timer = ctx.timers.every(2000, async () => {
        const n = await bytesIn(o.part());
        if (child === c) now = { ...now, percent: Math.max(now.percent, Math.min(99, Math.floor((n / o.bytes) * 100))) };
      });
      ctx.log.info(`installing ${o.name}`);
    },
    stop() {
      const c = child;
      child = null;
      timer?.dispose();
      now = { state: 'idle', percent: 0, error: null };
      void c?.stop();
    },
  };
}
