// Notifications on this phone (app/server/src/push.ts). Each browser has its own conditions, so the page first says which one
// is missing: an https address, and on an iPhone a LazyWhale opened from the home screen.
import { api } from '../api';
import { withBase } from './base';

export type PushHere = 'no-https' | 'home-screen' | 'unsupported' | 'denied' | 'off' | 'on';

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
/** The name LazyWhale has for a phone: the start of its address' checksum. */
const idOf = async (endpoint: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))).slice(0, 16);
const here = async () => (await navigator.serviceWorker.getRegistration(withBase('/')))?.pushManager.getSubscription() ?? null;

export async function pushHere(joined: string[]): Promise<PushHere> {
  if (!window.isSecureContext) return 'no-https';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return /iPhone|iPad/.test(navigator.userAgent) && !window.matchMedia('(display-mode: standalone)').matches ? 'home-screen' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  const sub = await here();
  return sub && Notification.permission === 'granted' && joined.includes(await idOf(sub.endpoint)) ? 'on' : 'off';
}

/** From a tap: the phone asks only then. `key` has to be here already, or the tap no longer counts. */
export async function turnPushOn(key: string) {
  if (await Notification.requestPermission() !== 'granted') return null;
  await navigator.serviceWorker.register(withBase('/push.js'), { scope: withBase('/') });
  const reg = await navigator.serviceWorker.ready;
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  // One made with another key (another Mac, a new data folder) would be refused.
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  return api.pushJoin((await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw })).toJSON());
}
export async function turnPushOff() {
  const sub = await here();
  if (!sub) return null;
  const s = await api.pushLeave(await idOf(sub.endpoint));
  await sub.unsubscribe();
  return s;
}
