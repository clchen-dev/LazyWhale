/** What the recognizers on the Mac take: 16,000 samples a second, one channel, 16 bits each. */
const RATE = 16_000;

/** The recording as such a WAV, so that nothing on the Mac has to convert it (plugins/voice/src/wav.ts reads it); as it was when the browser cannot read its own recording back. */
export async function toWav(recording: Blob): Promise<Blob> {
  try {
    // The browser gives the sound in the rate of the context that asks.
    const heard = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await recording.arrayBuffer());
    const sides = Array.from({ length: heard.numberOfChannels }, (_, i) => heard.getChannelData(i));
    const head = new DataView(new ArrayBuffer(44)), pcm = new Int16Array(heard.length);
    for (let i = 0; i < pcm.length; i++) {
      let sum = 0;
      for (const s of sides) sum += s[i]!;
      pcm[i] = Math.max(-1, Math.min(1, sum / sides.length)) * 32767;
    }
    const word = (at: number, s: string) => { for (let i = 0; i < s.length; i++) head.setUint8(at + i, s.charCodeAt(i)); };
    word(0, 'RIFF'); head.setUint32(4, 36 + pcm.byteLength, true); word(8, 'WAVEfmt '); head.setUint32(16, 16, true);
    head.setUint16(20, 1, true); head.setUint16(22, 1, true); head.setUint32(24, RATE, true); head.setUint32(28, RATE * 2, true);
    head.setUint16(32, 2, true); head.setUint16(34, 16, true); word(36, 'data'); head.setUint32(40, pcm.byteLength, true);
    return new Blob([head, pcm], { type: 'audio/wav' });
  } catch { return recording; }
}
