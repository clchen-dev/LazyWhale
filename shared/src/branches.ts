/**
 * How a release line's branch is named: capitals, a dot, a number (`REL.202610C.External`). Work is merged into such a
 * branch and never pushed to it, like main and master; the gate and the page tell it by this shape.
 */
export const RELEASE_LINE = /^[A-Z]{2,}\.\d/;

/** A release line as people say it: REL.202602AM3.External → AM3, REL.202610C.External → 10C. Other names stay as they are. */
export function shortBranch(b: string): string {
  const m = /^[A-Z]{2,}\.\d{4}(\d{2})([A-Z]\w*?)\.[A-Z][a-z]+(.*)$/.exec(b);
  return m ? (/^[A-Z]$/.test(m[2]!) ? m[1]! + m[2]! : m[2]!) + m[3]! : b;
}
