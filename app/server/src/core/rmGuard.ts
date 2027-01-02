import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { placed } from './gitCalls.ts';

/*
 * The hard rule against deleting the root or the home folder, in any spelling: `rm -rf ~`, `rm -r -f "$HOME"`,
 * `rm -rf -- /`, `cd ~ && rm -rf *`, `rm -rf /Users/<you>`. What is asked is where each path leads, not how it is written.
 */

/** Everything in a folder is the folder: `/*`, `~/.*`, `~/{*,.*}`. */
const ALL = /^[*.?{},[\]!]*[*?][*.?{},[\]!]*$/;
/** Folders right under / that hold nothing to keep. */
const LOOSE = new Set(['/tmp', '/private/tmp', '/private/var/tmp']);

function isRoot(path: string, home: string): boolean {
  if (LOOSE.has(path)) return false;
  // macOS compares names without upper and lower case.
  const p = path.toLowerCase(), h = home.toLowerCase();
  return p === '/' || h === p || h.startsWith(`${p}/`) || /^\/(?:private\/)?[^/]+$/.test(p);
}

export function deletesRoot(cmd: string, cwd = homedir(), home = homedir()): boolean {
  if (!/rm/.test(cmd) && !/\\|['"]/.test(cmd)) return false;
  for (const { words, at, prog, dir } of placed(cmd, cwd)) {
    if (prog !== 'rm') continue;
    const args = words.slice(at + 1), end = args.indexOf('--');
    const flags = (end < 0 ? args : args.slice(0, end)).filter((a) => a.startsWith('-'));
    if (!flags.some((f) => f === '--recursive' || /^-[a-zA-Z]*[rR]/.test(f))) continue;
    for (const a of args.filter((x, i) => !x.startsWith('-') || (end >= 0 && i > end))) {
      const path = a.replace(/^~(?=\/|$)/, home).replace(/^\$(?:HOME\b|\{HOME\})/, home).split('/');
      while (path.length > 1 && (path.at(-1) === '' || ALL.test(path.at(-1)!))) path.pop();
      const to = path.length === 1 && ALL.test(path[0]!) ? dir : resolve(dir, path.join('/') || '/');
      if (isRoot(to, home)) return true;
    }
  }
  return false;
}
