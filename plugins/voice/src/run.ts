import { execFile } from 'node:child_process';

/** Runs a program without a shell. Never throws: a failure comes back as a non-zero code. `signal` kills it early. */
export function run(cmd: string, args: string[], o: { timeoutMs: number; signal?: AbortSignal }): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = execFile(cmd, args, { timeout: o.timeoutMs, maxBuffer: 32 * 1024 * 1024, signal: o.signal }, (err, stdout, stderr) => {
      done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr: stderr || err?.message || '' });
    });
    // It may end before it reads its input; with no listener that error would count as the plugin's.
    child.stdin?.on('error', () => undefined);
  });
}
