// A page's tabs in one row, always reachable: those that do not fit are in a menu at its end, which shows their marks too.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { lang, tr } from '../lib/i18n';

export interface TabItem { key: string; label: string; mark?: ReactNode }

/** How many of them fit, in order; the one that is open is always among them. */
export function shownTabs<T extends { key: string }>(items: readonly T[], on: string, widths: readonly number[], room: number, more: number): { row: T[]; rest: T[] } {
  const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);
  if (sum(widths) <= room) return { row: [...items], rest: [] };
  const at = Math.max(0, items.findIndex((t) => t.key === on)), keep = new Set([at]);
  let used = more + (widths[at] ?? 0);
  for (let i = 0; i < items.length; i++) if (i !== at) { if (used + widths[i]! > room) break; used += widths[i]!; keep.add(i); }
  return { row: items.filter((_, i) => keep.has(i)), rest: items.filter((_, i) => !keep.has(i)) };
}

export function TabRow({ items, on, pick, label }: { items: readonly TabItem[]; on: string; pick: (key: string) => void; label: string }) {
  const box = useRef<HTMLDivElement>(null), ruler = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const [fit, setFit] = useState<{ widths: number[]; room: number; more: number } | null>(null);
  const [open, setOpen] = useState(false);
  // Measured on a copy nobody sees, so that a tab in the menu still has a width.
  useLayoutEffect(() => {
    const look = () => {
      const all = [...(ruler.current?.children ?? [])].map((c) => Math.ceil(c.getBoundingClientRect().width) + 2), room = Math.floor(box.current?.clientWidth ?? 0);
      const more = all.pop() ?? 0;
      setFit((was) => (was && was.room === room && was.more === more && was.widths.join() === all.join() ? was : { widths: all, room, more }));
    };
    look();
    const o = new ResizeObserver(look);
    if (box.current) o.observe(box.current);
    if (ruler.current) o.observe(ruler.current);
    return () => o.disconnect();
  }, [items.length, lang()]);
  const { row, rest } = fit ? shownTabs(items, on, fit.widths, fit.room, fit.more) : { row: [...items], rest: [] };
  const shows = open && rest.length > 0;
  useEffect(() => {
    if (!shows) return;
    menu.current?.querySelector('button')?.focus();
    const away = (e: PointerEvent) => { if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [shows]);
  const close = () => { setOpen(false); button.current?.focus(); };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); return close(); }
    if (e.key === 'Tab') return setOpen(false);
    const all = [...(menu.current?.querySelectorAll('button') ?? [])], i = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };
  const marks = rest.filter((t) => t.mark).map((t) => <span key={t.key}>{t.mark}</span>);
  return (
    <div className="tab-list" ref={box}>
      <div className="tab-ruler" ref={ruler} aria-hidden>
        {items.map((t) => <span key={t.key} className="tab on">{t.label}{t.mark}</span>)}
        <span className="tab">{tr('task.more')} ▾{marks}</span>
      </div>
      <div className="tab-row" role="tablist" aria-label={label}>
        {row.map((t) => (
          <button key={t.key} role="tab" type="button" aria-selected={t.key === on} className={`tab ${t.key === on ? 'on' : ''}`} onClick={() => pick(t.key)}>{t.label}{t.mark}</button>
        ))}
      </div>
      {rest.length > 0 && (
        <div className="tab-more">
          <button type="button" className="tab" ref={button} aria-haspopup="menu" aria-expanded={shows} onClick={() => setOpen(!shows)}>{tr('task.more')} <span aria-hidden>▾</span>{marks}</button>
          {shows && (
            <div className="more-menu" role="menu" aria-label={tr('task.more')} ref={menu} onKeyDown={keys}>
              {rest.map((t) => <button key={t.key} type="button" role="menuitem" onClick={() => { pick(t.key); close(); }}>{t.label}{t.mark}</button>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
