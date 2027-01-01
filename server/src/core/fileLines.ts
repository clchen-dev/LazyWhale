// Reading large files without stopping the server. One Node process serves the page, every terminal and the hooks, so
// anything synchronous and slow freezes them all: in an earlier tool the page and its terminals froze for 25 s every 5
// minutes while a pass read every transcript with readFileSync. Claude transcripts run to hundreds of MB, so new code
// reads them here: line by line from a stream, or just their first or last bytes. (sessions.ts keeps its capped
// synchronous read for a single transcript's tail; anything that walks many files uses these.)
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';

/** The file's lines, read in chunks, so other work (terminals, pushes) runs in between. */
export async function* fileLines(file: string): AsyncGenerator<string> {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  try { for await (const line of rl) yield line; } finally { rl.close(); }
}

/** The first `bytes` of a file as text ('' when unreadable). */
export async function fileHead(file: string, bytes: number): Promise<string> {
  let fh;
  try {
    fh = await open(file, 'r');
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch { return ''; } finally { await fh?.close().catch(() => undefined); }
}

/** The last `bytes` of a file as text, from the first whole line ('' when unreadable). */
export async function fileTail(file: string, bytes: number): Promise<string> {
  let fh;
  try {
    fh = await open(file, 'r');
    const { size } = await fh.stat();
    const n = Math.min(size, bytes);
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, size - n);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    return n < size ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; } finally { await fh?.close().catch(() => undefined); }
}
