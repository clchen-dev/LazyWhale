/*
 * A diff read line by line with its place kept: a line is a header until the file's first `@@`, and content after it.
 * Told by its look alone, an added line that starts with `++` and a removed one that starts with `-- ` are taken for
 * the headers `+++` and `---` and dropped.
 */
export interface DiffLine { /** In a file's header, before its first hunk. */ header: boolean; /** Of a merge: one column for each parent. */ combined: boolean; text: string }

export function diffLines(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let header = true, combined = false;
  for (const text of diff.split('\n')) {
    const start = /^diff --(git|cc|combined) /.exec(text);
    if (start) { header = true; combined = start[1] !== 'git'; }
    else if (/^@@/.test(text)) { header = false; continue; }
    out.push({ header, combined, text });
  }
  return out;
}

/** Only the lines a diff adds; of a merge, those that are new to one of its parents at least. */
export const addedLines = (diff: string): string => diffLines(diff).flatMap((l) => {
  if (l.header) return [];
  if (l.combined) return /^(?:\+[ +]| \+)/.test(l.text) ? [l.text.slice(2)] : [];
  return l.text.startsWith('+') ? [l.text.slice(1)] : [];
}).join('\n');
