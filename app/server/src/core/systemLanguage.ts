import { execFile } from 'node:child_process';

/*
 * The languages this computer is set to, the preferred one first: what "System" under Settings → Language follows.
 * macOS keeps them in its own settings (a service gets no useful LANG there); elsewhere LANG says it. The phone's page
 * follows this computer too: LazyWhale and the sessions write in one language, wherever it is read.
 * It runs `defaults` itself, not through sh.ts, which needs the settings this is a part of.
 */
let preferred: string[] = [];

const fromEnv = () => [process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ''].map((l) => l.replace(/\..*$/, '').replace('_', '-'));

/** Read anew; true when it is another than before. LAZYWHALE_SYSTEM_LANG stands in for it in a test ("zh-Hans-CA,en-CA"). */
export async function readSystemLanguage(): Promise<boolean> {
  const before = preferred.join();
  const said = process.env.LAZYWHALE_SYSTEM_LANG;
  if (said !== undefined) preferred = said.split(',');
  else if (process.platform !== 'darwin') preferred = fromEnv();
  else {
    const out = await new Promise<string>((done) => execFile('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { timeout: 3000 }, (e, text) => done(e ? '' : text)));
    const list = out.match(/[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*/g);
    if (list) preferred = list; else if (!preferred.length) preferred = fromEnv();
  }
  return preferred.join() !== before;
}
await readSystemLanguage();

/** The first of this computer's languages that LazyWhale has (zh-Hans-CA → zh), else English. */
export function systemLanguage(has: (code: string) => boolean): string {
  for (const tag of preferred) {
    const parts = tag.toLowerCase().split('-');
    for (let n = Math.min(parts.length, 2); n > 0; n--) { const code = parts.slice(0, n).join('-'); if (has(code)) return code; }
  }
  return 'en';
}
