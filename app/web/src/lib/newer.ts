/** The page's own files named in its HTML. */
export const filesIn = (html: string): string[] => [...html.matchAll(/(?:src|href)="[^"]*?(assets\/[^"?#]+)/g)].map((m) => m[1]!);
/** Does the server have another page than the one that is open? `open`: the addresses of the files the open page uses. */
export function isNewer(html: string, open: string[]): boolean {
  const mine = filesIn(open.map((a) => `src="${a}"`).join(' '));
  return mine.length > 0 && filesIn(html).some((f) => !mine.includes(f));
}

/** Something is being typed that a reload would lose: a box without a draft (a form in the settings). */
export function typingUnkept(el: { tagName: string; type?: string; value?: string; className?: string } | null, kept: (text: string) => boolean): boolean {
  if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || /\bxterm/.test(el.className ?? '')) return false;
  if (/^(checkbox|radio|button|submit|range|color|file)$/.test(el.type ?? '')) return false;
  return !!el.value && !kept(el.value);
}
