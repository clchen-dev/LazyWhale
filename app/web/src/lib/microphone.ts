// Only a native window knows whether macOS itself denied access.
export interface Microphone {
  ask?(): Promise<'granted' | 'denied' | 'restricted'>;
  settings(): Promise<void>;
}
const host = typeof window === 'undefined' ? undefined : window as unknown as {
  lazywhaleApp?: { mic?: Microphone }; whaleDesktop?: { mic?: Microphone };
};
export const microphone = host?.lazywhaleApp?.mic ?? host?.whaleDesktop?.mic;
export async function permission(mic?: Microphone) {
  if (!mic?.ask) return 'web';
  try { return await mic.ask(); } catch { return 'unavailable'; }
}
