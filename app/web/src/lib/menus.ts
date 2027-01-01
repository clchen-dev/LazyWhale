import { useEffect, useRef } from 'react';

/*
 * Pop-up menus close the way a Mac menu does: a click anywhere else, Escape, or choosing something in it. One place for
 * all of them: `<details class="more">` (the ⋯ menus) is covered by watchMenus, a menu held in state uses useAway.
 */
const openMenus = () => [...document.querySelectorAll<HTMLDetailsElement>('details.more[open]')];

/** Called once by the page. It listens before anything else on the page, so a terminal that keeps its clicks still counts as "elsewhere". */
export function watchMenus() {
  document.addEventListener('pointerdown', (e) => {
    for (const m of openMenus()) if (!m.contains(e.target as Node)) m.removeAttribute('open');
  }, true);
  // Seen on the way in, since some items keep their click to themselves; closed once the item's own handler has run.
  document.addEventListener('click', (e) => {
    const menu = (e.target as Element | null)?.closest?.('.more-menu button')?.closest('details.more');
    if (menu) setTimeout(() => menu.removeAttribute('open'));
  }, true);
  document.addEventListener('keydown', (e) => {
    const open = e.key === 'Escape' ? openMenus() : [];
    if (!open.length) return;
    // This Escape is for the menu: it does not also stop what the session is doing.
    e.preventDefault(); e.stopPropagation();
    for (const m of open) { m.removeAttribute('open'); m.querySelector('summary')?.focus(); }
  }, true);
}

/** For a menu held in state: `close` is called on a click outside the returned element, and on Escape. */
export function useAway<T extends HTMLElement>(open: boolean, close: () => void) {
  const box = useRef<T>(null), then = useRef(close);
  then.current = close;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) then.current(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); then.current(); } };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  return box;
}
