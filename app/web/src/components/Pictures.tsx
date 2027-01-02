// Pictures, small in the page and large over it. A tap opens one; the same tap, the ×, Esc or the phone's Back closes it,
// and the conversation is where it was. Nothing leaves the page: a link to the file itself made a phone download it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { showPictures, useUi } from '../store';
import { tr } from '../lib/i18n';

/** Shows these pictures over the page, starting with the `i`th. */
export const openPictures = (urls: string[], i = 0) => showPictures({ urls, i });

/** A picture in a message, small. Several sent together are leafed through. */
export function Thumb({ urls, i, alt }: { urls: string[]; i: number; alt?: string }) {
  const name = alt || tr('attach.image', { number: i + 1 });
  const [gone, setGone] = useState(false);
  if (gone) return <span className="pic-gone">{tr('pictures.isGone', { name })}</span>;
  return (
    <button type="button" className="pic-thumb" aria-label={tr('pictures.enlarge', { name })} onClick={() => openPictures(urls, i)}>
      <img src={urls[i]} alt="" loading="lazy" onError={() => setGone(true)} />
    </button>
  );
}

const MOST = 6;
let stepBack: ReturnType<typeof setTimeout> | undefined;
const onStep = () => !!(window.history.state as { picture?: boolean } | null)?.picture;
interface At { s: number; x: number; y: number }
const WHOLE: At = { s: 1, x: 0, y: 0 };

function Viewer({ urls, first, close }: { urls: string[]; first: number; close: () => void }) {
  const [i, setI] = useState(first);
  const stage = useRef<HTMLDivElement>(null), img = useRef<HTMLImageElement>(null), x = useRef<HTMLButtonElement>(null);
  const at = useRef<At>(WHOLE);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const move = useRef<{ x: number; y: number; from: At; moved: boolean; pinched: boolean; mouse: boolean } | null>(null);
  const pinch = useRef<{ gap: number; x: number; y: number; from: At } | null>(null);
  const tap = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);

  const draw = (glide: boolean, drop = 0) => {
    const el = img.current, a = at.current;
    if (!el) return;
    el.style.transition = glide ? 'transform .18s ease-out' : 'none';
    el.style.transform = `translate(${a.x}px, ${a.y}px) scale(${a.s})`;
    if (stage.current) { stage.current.style.setProperty('--dim', String(1 - Math.min(0.6, Math.abs(drop) / 500))); stage.current.dataset.zoomed = String(a.s > 1); }
  };
  /** Kept on the screen: an edge of an enlarged picture does not come further in than the screen's own. */
  const held = ({ s, x: px, y: py }: At): At => {
    const el = img.current, box = stage.current;
    if (!el || !box || s <= 1) return WHOLE;
    const w = Math.max(0, (el.offsetWidth * s - box.clientWidth) / 2), h = Math.max(0, (el.offsetHeight * s - box.clientHeight) / 2);
    return { s, x: Math.min(w, Math.max(-w, px)), y: Math.min(h, Math.max(-h, py)) };
  };
  /** A point of the screen, from the middle of the stage. */
  const from = (cx: number, cy: number) => { const r = stage.current!.getBoundingClientRect(); return { x: cx - r.left - r.width / 2, y: cy - r.top - r.height / 2 }; };
  /** Enlarged to `s`, with what is under that point staying under it. */
  const zoomed = (a: At, s0: number, cx: number, cy: number): At => { const s = Math.min(MOST, Math.max(1, s0)), p = from(cx, cy), k = s / a.s; return { s, x: p.x - (p.x - a.x) * k, y: p.y - (p.y - a.y) * k }; };
  const toggle = (cx: number, cy: number) => {
    const el = img.current;
    if (!el) return;
    // To its own size, and at least to where small writing can be read: across the screen and then some.
    const real = el.naturalWidth / Math.max(1, el.offsetWidth), across = stage.current!.clientWidth / Math.max(1, el.offsetWidth);
    at.current = at.current.s > 1 ? WHOLE : held(zoomed(at.current, Math.min(4, Math.max(2, across, Math.min(real, 3))), cx, cy));
    draw(true);
  };
  const go = (n: number) => { if (n >= 0 && n < urls.length) setI(n); };
  useLayoutEffect(() => { at.current = WHOLE; draw(false); }, [i]);

  // Back closes it: a step of its own in the browser's history, which the page's router does not look at.
  const done = useRef(close);
  done.current = close;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    // A box you were typing in lets go, so the phone's keys do not stand over the picture.
    before?.blur();
    x.current?.focus({ preventScroll: true });
    clearTimeout(stepBack);
    if (!onStep()) History.prototype.pushState.call(window.history, { ...(window.history.state as object | null), picture: true }, '');
    let back = false;
    const onBack = () => { back = true; done.current(); };
    window.addEventListener('popstate', onBack);
    return () => {
      window.removeEventListener('popstate', onBack);
      clearTimeout(tap.current?.timer);
      // A moment later: React's development mode takes every part away once and puts it back.
      if (!back) stepBack = setTimeout(() => { if (onStep()) window.history.back(); });
      if (before?.matches('button, a')) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') return;
      e.stopPropagation(); // the page's own keys rest meanwhile
      if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'ArrowLeft') go(i - 1); else if (e.key === 'ArrowRight') go(i + 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  useEffect(() => {
    const el = stage.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) at.current = held(zoomed(at.current, at.current.s * Math.exp(-e.deltaY / 120), e.clientX, e.clientY));
      else at.current = held({ ...at.current, x: at.current.x - e.deltaX, y: at.current.y - e.deltaY });
      draw(false);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const two = () => { const [a, b] = [...fingers.current.values()]; return { gap: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)), x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 }; };
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    stage.current!.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 2) { pinch.current = { ...two(), from: at.current }; if (move.current) move.current.pinched = true; }
    else if (fingers.current.size === 1) move.current = { x: e.clientX, y: e.clientY, from: at.current, moved: false, pinched: false, mouse: e.pointerType === 'mouse' };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current, m = move.current;
    if (p && fingers.current.size === 2) {
      const now = two(), z = zoomed(p.from, p.from.s * now.gap / p.gap, p.x, p.y);
      at.current = { ...z, x: z.x + now.x - p.x, y: z.y + now.y - p.y };
      return draw(false);
    }
    if (!m || m.pinched) return;
    const dx = e.clientX - m.x, dy = e.clientY - m.y;
    if (!m.moved && Math.hypot(dx, dy) < 8) return;
    m.moved = true;
    if (m.from.s > 1) { at.current = held({ ...m.from, x: m.from.x + dx, y: m.from.y + dy }); return draw(false); }
    // Whole: sideways is the next one, up or down puts it away.
    const side = Math.abs(dx) > Math.abs(dy);
    at.current = { s: 1, x: side ? dx : 0, y: side ? 0 : dy };
    draw(false, side ? 0 : dy);
  };
  const onUp = (e: React.PointerEvent) => {
    if (!fingers.current.delete(e.pointerId)) return;
    const m = move.current;
    if (pinch.current) { pinch.current = null; at.current = held(at.current); draw(true); }
    if (fingers.current.size || !m) return;
    move.current = null;
    if (m.pinched) return;
    if (e.type === 'pointercancel') { at.current = held(at.current); return draw(true); }
    if (m.moved) {
      if (m.from.s > 1) return;
      const { x: dx, y: dy } = at.current;
      if (Math.abs(dy) > 90) return close();
      at.current = WHOLE;
      if (Math.abs(dx) > 50 && urls[i + (dx < 0 ? 1 : -1)]) return go(i + (dx < 0 ? 1 : -1));
      return draw(true);
    }
    const r = img.current!.getBoundingClientRect(), on = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    // A mouse: on the picture larger and back, beside it away. A finger: twice larger and back, once away.
    if (m.mouse) return on ? toggle(e.clientX, e.clientY) : close();
    const was = tap.current;
    clearTimeout(was?.timer);
    tap.current = null;
    if (was && Math.hypot(was.x - e.clientX, was.y - e.clientY) < 40) return toggle(e.clientX, e.clientY);
    tap.current = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { tap.current = null; close(); }, 280) };
  };

  const name = tr('attach.image', { number: i + 1 });
  return createPortal(
    <div className="pic-view" role="dialog" aria-modal="true" aria-label={name}>
      <div className="pic-stage" ref={stage} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <img key={urls[i]} ref={img} src={urls[i]} alt={name} draggable={false} />
      </div>
      <div className="pic-top">
        {urls.length > 1 ? <span aria-live="polite">{i + 1} / {urls.length}</span> : <span />}
        <button ref={x} type="button" className="pic-btn" aria-label={tr('common.close')} onClick={close}>×</button>
      </div>
      {i > 0 && <button type="button" className="pic-btn pic-side" aria-label={tr('phoneView.previous')} onClick={() => go(i - 1)}>‹</button>}
      {i < urls.length - 1 && <button type="button" className="pic-btn pic-side next" aria-label={tr('phoneView.next')} onClick={() => go(i + 1)}>›</button>}
    </div>, document.body);
}

/** Once in each page's frame. */
export function PictureViewer() {
  const open = useUi((s) => s.pictures);
  return open ? <Viewer key={open.urls.join()} urls={open.urls} first={open.i} close={() => showPictures(null)} /> : null;
}
