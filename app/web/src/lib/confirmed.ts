import { tr } from './i18n';
import { composing } from './composing';

/*
 * Asking before something is done. The browser's own confirm() and prompt() are not used anywhere: in the Mac app they
 * answer before you have (confirm() gives a promise there, which counts as yes), so the step went ahead at once.
 * app/web/test/confirms.mts keeps them out. This is a <dialog> of the page, the same in a browser, in the app and on a
 * phone: it waits, and everything that is not the button that says yes is a no (Esc, the other button, leaving the page).
 */

/** The question is the heading, what stands before or after it the text. */
export function parts(text: string): { title: string; more: string } {
  const t = text.trim();
  const first = /^([\s\S]*?[?？])(?=\s|[^\x00-\x7f]|$)([\s\S]*)$/.exec(t);
  if (!first) return { title: t, more: '' };
  if (first[2]!.trim()) return { title: first[1]!.trim(), more: first[2]!.trim() };
  const last = /^([\s\S]*[.。!！])\s*([^.。!！]+[?？])$/.exec(t);
  return last ? { title: last[2]!.trim(), more: last[1]!.trim() } : { title: t, more: '' };
}

interface Ask { /** What the button that says yes reads. */ yes: string; /** Something is lost: red, and Enter does not say yes. */ bad?: boolean }

function open(text: string, { yes, bad }: Ask, field: boolean): Promise<string | null> {
  return new Promise((done) => {
    const d = document.createElement('dialog'), { title, more } = parts(text);
    d.className = 'ask';
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, words = '') => { const e = document.createElement(tag); e.className = cls; e.textContent = words; return e; };
    const h = el('h2', 'ask-t', title), p = el('p', 'ask-more', more), row = el('div', 'ask-do');
    h.id = 'ask-t'; p.id = 'ask-more';
    d.setAttribute('aria-labelledby', h.id);
    if (more) d.setAttribute('aria-describedby', p.id);
    const input = field ? el('input', 'input') : null;
    input?.setAttribute('aria-labelledby', h.id);
    const no = el('button', 'btn', tr('common.cancel')), go = el('button', `btn ${bad ? 'bad' : 'on'}`, yes);
    no.type = go.type = 'button';
    row.append(no, go);
    d.append(h, ...(more ? [p] : []), ...(input ? [input] : []), row);
    const before = document.activeElement;
    let over = false;
    const end = (v: string | null) => {
      if (over) return;
      over = true;
      window.removeEventListener('popstate', gone);
      d.close(); d.remove();
      if (before instanceof HTMLElement) before.focus();
      done(v);
    };
    const gone = () => end(null);
    window.addEventListener('popstate', gone);
    d.addEventListener('cancel', (e) => { e.preventDefault(); end(null); });
    d.addEventListener('close', () => end(null));
    // The page's shortcuts and menus do not hear keys meant for the question; a held Enter does not answer the next one.
    d.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.repeat || composing(e))) e.preventDefault();
      else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); end(input!.value); }
    });
    no.addEventListener('click', () => end(null));
    go.addEventListener('click', () => end(input ? input.value : ''));
    document.body.append(d);
    d.showModal();
    (input ?? (bad ? no : go)).focus();
  });
}

/** Waits for the answer: true only when the button that says yes was pressed. */
export const confirmed = async (text: string, ask: Ask): Promise<boolean> => (await open(text, ask, false)) !== null;
/** One line of text, or null when it was left. */
export const askedFor = (text: string, ask: Ask): Promise<string | null> => open(text, ask, true);
