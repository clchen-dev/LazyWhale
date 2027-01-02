import { join } from 'node:path';
import { cfg, ctx } from './host.ts';
import { installer as make } from './modelInstall.ts';
import { qwenMissing } from './qwen.ts';

/* How LazyWhale gets Qwen3-ASR: scripts/voice-qwen.sh, started by modelInstall.ts. */

/** The program that installs it; a test puts a stand-in here. */
export const installer = { script: () => join(ctx.config.get<string>('root'), 'scripts', 'voice-qwen.sh') };

/** MLX runs on Apple silicon only. */
export const qwenSupported = () => process.platform === 'darwin' && process.arch === 'arm64';

/** Not when your config names a Python or a model of its own. The bytes are the model's size: nearly all of the download. */
export const qwenInstaller = make({
  name: 'Qwen3-ASR', program: 'install', script: () => installer.script(), part: () => `${cfg().qwenModel}.part`, bytes: 2.47e9,
  can: () => qwenSupported() && !cfg().qwenChosen, missing: qwenMissing,
});
