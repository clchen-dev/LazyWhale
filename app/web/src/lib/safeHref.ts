// Links whose address comes from outside text: a message's permalink, a session's evidence, a model's summary, a
// PR or ticket URL read from GitHub or Jira (docs/SECURITY-UPGRADE.md S17). React already refuses javascript:, but an
// app scheme (smb:, vscode:, file:) would still open Finder or an app after a browser prompt. Only web and mail
// addresses are links; an address of LazyWhale's own page (a relative path) stays one.

const OK = new Set(['http:', 'https:', 'mailto:']);

/** The address when it is a web or mail address, else undefined (the element renders without a link). */
export function safeHref(u: string | null | undefined): string | undefined {
  if (!u) return undefined;
  try {
    return OK.has(new URL(u, window.location.href).protocol) ? u : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether an image address is LazyWhale's own picture (an upload, a pet frame, a picture the page made): only those are
 * shown inline. Any other path on LazyWhale's own address is not a picture: `![](/api/doctor)` in a mail would otherwise
 * make the page ask LazyWhale for that route on every render.
 */
export function ownImage(u: string | null | undefined): boolean {
  if (!u) return false;
  try {
    const p = new URL(u, window.location.href);
    if (p.protocol === 'blob:') return true;
    return p.origin === window.location.origin && /^\/api\/(uploads|plugins\/lazywhale\.pets\/file)\//.test(p.pathname);
  } catch {
    return false;
  }
}
