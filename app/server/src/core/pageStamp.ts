import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.ts';

/** Which build of the page is in `dir`: its HTML names every script by hash, so another build has another stamp. '' when none is built. */
export function pageStampOf(dir: string): string {
  const h = createHash('sha256');
  let any = false;
  for (const f of ['index.html', 'pet.html']) if (existsSync(join(dir, f))) { any = true; h.update(readFileSync(join(dir, f))); }
  return any ? h.digest('hex').slice(0, 12) : '';
}
/** The page this server came up with. An open page that sees it change was left over from before an update, and reloads (app/web/src/lib/newPage.ts). */
export const pageStamp = pageStampOf(config.webDist);
