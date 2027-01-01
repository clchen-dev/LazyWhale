/** The most lines a text box shows before it scrolls. */
export const MOST_LINES = 10;

/**
 * Makes a text box as tall as what is in it: lines that wrap count, not only the ones ended with Shift+Enter (a long
 * text used to stay in a box one line high, its upper lines cut off under the images above it). Never under its `rows`;
 * past MOST_LINES, or 40% of a low window, it scrolls, its upper edge faded (`.long`) so no line looks cut off.
 */
export function fitText(el: HTMLTextAreaElement) {
  el.style.height = el.value ? 'auto' : '';
  el.style.overflowY = '';
  el.classList.remove('long');
  if (!el.value) return; // its rows; a long hint is cut
  const c = getComputedStyle(el), line = parseFloat(c.lineHeight) || parseFloat(c.fontSize) * 1.5;
  const pad = parseFloat(c.paddingTop) + parseFloat(c.paddingBottom), edge = el.offsetHeight - el.clientHeight;
  const lines = Math.max(el.rows, Math.min(MOST_LINES, Math.floor(window.innerHeight * 0.4 / line)));
  const need = el.scrollHeight, most = Math.ceil(lines * line + pad);
  el.style.height = `${Math.min(need, most) + edge}px`;
  el.style.overflowY = need > most ? 'auto' : 'hidden';
  el.classList.toggle('long', need > most);
}
