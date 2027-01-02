/*
 * The recordings as the recognizers take them: 16 kHz, one channel, 16-bit WAV. The page sends them like
 * that already, so no other program has to convert them.
 */

export const RATE = 16_000;

/** The sound in a 16 kHz mono 16-bit WAV; null when it is anything else. */
export function readWav(b: Buffer): Int16Array | null {
  if (b.length < 44 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return null;
  let right = false;
  for (let at = 12; at + 8 <= b.length;) {
    const name = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4), from = at + 8;
    if (name === 'fmt ' && from + 16 <= b.length) right = b.readUInt16LE(from) === 1 && b.readUInt16LE(from + 2) === 1 && b.readUInt32LE(from + 4) === RATE && b.readUInt16LE(from + 14) === 16;
    if (name === 'data') {
      if (!right) return null;
      // A recording that was cut off says more than there is.
      const n = Math.floor(Math.min(size, b.length - from) / 2);
      return new Int16Array(b.buffer.slice(b.byteOffset + from, b.byteOffset + from + n * 2));
    }
    at = from + size + (size % 2);
  }
  return null;
}

/** A WAV of it, with a little silence before and after: the recognizers lose a word that starts or ends right at the edge. */
export function writeWav(pcm: Int16Array, before = 0, after = 0): Buffer {
  const b = Buffer.alloc(44 + (before + pcm.length + after) * 2);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'latin1'); b.writeUInt32LE(b.length - 44, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2).copy(b, 44 + before * 2);
  return b;
}

/** 20 ms: how finely it looks for a pause; and 0.3 s: how long the quiet must last. */
const STEP = RATE / 50, QUIET = 15;

/**
 * A long recording in pieces of at most `max` seconds, each cut in the middle of the quietest 0.3 s after `min` seconds:
 * for a recognizer that was made for sentences.
 */
export function pieces(pcm: Int16Array, min: number, max: number): Int16Array[] {
  const loud: number[] = [0];
  for (let i = 0; i + STEP <= pcm.length; i += STEP) {
    let sum = 0;
    for (let k = i; k < i + STEP; k++) sum += pcm[k]! * pcm[k]!;
    loud.push(loud.at(-1)! + sum);
  }
  const out: Int16Array[] = [];
  let from = 0;
  while (pcm.length - from > max * RATE) {
    const first = Math.ceil((from + min * RATE) / STEP), last = Math.floor((from + max * RATE) / STEP) - QUIET;
    let best = first;
    for (let s = first; s <= last; s++) if (loud[s + QUIET]! - loud[s]! < loud[best + QUIET]! - loud[best]!) best = s;
    const cut = (best + Math.floor(QUIET / 2)) * STEP;
    out.push(pcm.subarray(from, cut));
    from = cut;
  }
  out.push(pcm.subarray(from));
  return out;
}
