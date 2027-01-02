// One xterm.js terminal attached to a tmux target over /ws/term.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { osc52Text, pasteSafe } from '@ws/shared';
import { api } from '../api';
import { openSocket } from '../lib/browser';
import { copyText } from '../lib/clipboard';
import { tr } from '../lib/i18n';
import { useTermTheme } from '../lib/termTheme';
import { toast } from '../store';
import { TermPictures } from './TermPictures';
import { composing } from '../lib/composing';

/** A program's copy (OSC 52) reaches your clipboard only this soon after you clicked or typed in its terminal. */
const COPY_WINDOW_MS = 3000;


const URL_RE = /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/g;
/** Opens a web link from the terminal in a new tab. Nothing else (file:, javascript:) is opened. */
function openLink(uri: string) {
  if (!/^https?:\/\//i.test(uri)) return;
  window.open(uri, '_blank', 'noopener,noreferrer');
}

/** A path as a shell word, the way a terminal types a dropped file: quoted only when it holds more than letters, digits and `_ . / -`. */
const shellWord = (p: string) => (/^[\w./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);

type Conn = 'connecting' | 'open' | 'retrying' | 'closed';
/** A dropped terminal (server restart, a session waking) reconnects on its own this many times before asking. */
const RETRIES = 5;

/** What the page can do with an open terminal: paste text at its prompt (as a paste, so nothing is submitted), focus it, and tell whether it is connected (a paste while it is not is lost). */
export interface TermApi { paste: (text: string) => void; focus: () => void; connected: () => boolean }

/** The terminal's text: 13px on a 13-inch screen, larger with the window like the rest of the page (app/shared/src/size.ts). */
const termSize = () => Math.round(13 * (parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1));

/**
 * onClosed: told each time the connection closes (e.g. the shell in it exited), before any reconnect.
 * onApi: given the terminal's TermApi when it is made, and null when it goes. children: laid over the terminal.
 */
export function XTerm({ target, label, focusTick = 0, onClosed, onApi, children }: { target: string; label: string; focusTick?: number; onClosed?: () => void; onApi?: (api: TermApi | null) => void; children?: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const apiCb = useRef(onApi);
  apiCb.current = onApi;
  const [drawn, setDrawn] = useState<Terminal | null>(null);
  const [conn, setConn] = useState<Conn>('connecting');
  const [attempt, setAttempt] = useState(0);
  const tries = useRef(0);
  // The color scheme (settings.termTheme): a new terminal starts in it, an open one switches on the spot.
  const look = useTermTheme();
  const theme = look.theme;
  const lookRef = useRef(look);
  lookRef.current = look;
  useEffect(() => {
    const t = termRef.current;
    if (!t) return;
    t.options.theme = look.theme;
    t.options.minimumContrastRatio = look.minimumContrastRatio;
  }, [look.theme, look.minimumContrastRatio]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    const term = new Terminal({
      // MesloLGS NF has the Nerd Font icons powerlevel10k draws; see the @font-face rules in styles.css.
      fontFamily: "'MesloLGS NF', 'IBM Plex Mono', ui-monospace, Menlo, monospace",
      fontSize: termSize(),
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 10000,
      theme: lookRef.current.theme,
      minimumContrastRatio: lookRef.current.minimumContrastRatio,
      allowProposedApi: true,
      // Links a program marks itself (OSC 8; Claude Code does for URLs and files). xterm's own handler asks through
      // confirm() and then calls window.open() with no URL; an embedded browser that shows no dialog makes that a
      // dead click (the link underlines on hover and nothing happens). Open it directly instead; web links only.
      linkHandler: { activate: (_e, uri) => openLink(uri), allowNonHttpProtocols: false },
      // Option+drag selects the terminal's own text even while the program takes the mouse (Claude Code does), and
      // Cmd+C copies it: the "hold Option while selecting for native copy" Claude Code itself suggests.
      macOptionClickForcesSelection: true,
    });
    // Copying. Claude Code takes the mouse: it draws its own selection and, when you let go, hands the text to tmux
    // (`tmux load-buffer -w`), which passes it to the attached terminal as OSC 52; tmux's own copy mode in a plain shell
    // does the same. xterm ignores OSC 52 by itself, so the selection looked uncopyable. Put it on your clipboard, but
    // only right after you clicked or typed here: a program printing OSC 52 on its own does not replace your clipboard.
    let lastAct = 0;
    const acted = () => { lastAct = Date.now(); };
    el.addEventListener('pointerup', acted, true);
    el.addEventListener('keydown', acted, true);
    const osc52 = term.parser.registerOscHandler(52, (data) => {
      const text = osc52Text(data);
      if (text != null && Date.now() - lastAct < COPY_WINDOW_MS) {
        void copyText(text).then((ok) => toast(ok ? tr('xTerm.copiedToYourClipboard') : tr('xTerm.couldNotCopyTo'), !ok));
      }
      return true; // handled: never answered and never printed
    });
    // URLs printed as plain text (no OSC 8, or tmux dropped it): the same click opens them.
    const plainLinks = term.registerLinkProvider({
      provideLinks(y, done) {
        const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
        const links = [...line.matchAll(URL_RE)].map((m) => {
          const text = m[0].replace(/[.,;:!?)\]}'"]+$/, '');
          return { text, range: { start: { x: m.index + 1, y }, end: { x: m.index + text.length, y } }, activate: () => openLink(text) };
        });
        done(links.length ? links : undefined);
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    termRef.current = term;
    // Open only after the font has loaded, so xterm measures the right cell size.
    const fontsReady = Promise.all([
      document.fonts.load("13px 'MesloLGS NF'"),
      document.fonts.load("bold 13px 'MesloLGS NF'"),
    ]).catch(() => undefined);

    setConn('connecting');
    const ws = openSocket(`ws/term?target=${encodeURIComponent(target)}`);
    ws.binaryType = 'arraybuffer';
    const send = (msg: object) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
    const resize = () => {
      if (!term.element) return; // not opened yet
      const size = termSize();
      if (term.options.fontSize !== size) term.options.fontSize = size;
      try {
        fit.fit();
      } catch {
        return; // not laid out yet
      }
      send({ type: 'resize', cols: term.cols, rows: term.rows });
    };

    void fontsReady.then(() => {
      if (disposed) return;
      term.open(el);
      try { term.loadAddon(new WebglAddon()); } catch { /* falls back to the DOM renderer */ }
      resize();
      setDrawn(term);
    });
    let openedAt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // In use: while this terminal is on a page you are looking at, the server is told every 20 s, with how long ago
    // you last touched the page, and its session is not put to sleep. A hidden page says "away" at once.
    let touched = Date.now();
    const touch = () => { touched = Date.now(); };
    const beat = () => send(document.visibilityState === 'visible' && el.offsetParent ? { type: 'seen', quietMs: Date.now() - touched } : { type: 'away' });
    const TOUCH = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    for (const e of TOUCH) window.addEventListener(e, touch, { capture: true, passive: true });
    document.addEventListener('visibilitychange', beat);
    const beats = setInterval(beat, 20_000);
    ws.onopen = () => {
      openedAt = Date.now();
      setConn('open');
      beat();
      void fontsReady.then(() => !disposed && resize());
    };
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') term.write(e.data);
      else term.write(new Uint8Array(e.data as ArrayBuffer));
    };
    ws.onclose = () => {
      if (disposed) return;
      onClosed?.();
      // A connection that lived a while was a real session: start counting retries afresh.
      if (openedAt && Date.now() - openedAt > 10_000) tries.current = 0;
      if (tries.current < RETRIES) {
        tries.current += 1;
        setConn('retrying');
        retryTimer = setTimeout(() => setAttempt((n) => n + 1), Math.min(1000 * 2 ** (tries.current - 1), 8000));
      } else {
        setConn('closed');
      }
    };
    const input = term.onData((data) => send({ type: 'input', data }));
    // Shift+Enter starts a new line instead of sending: it goes out as a line feed (Ctrl+J), which Claude Code reads
    // as "new line" (a terminal sends the same \r for Enter and Shift+Enter). xterm asks for keydown, keypress and
    // keyup alike; all three are kept from it, and only the keydown sends.
    term.attachCustomKeyEventHandler((e) => {
      if (e.key !== 'Enter' || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || composing(e)) return true;
      if (e.type === 'keydown') send({ type: 'input', data: '\n' });
      return false;
    });
    // term.paste wraps the text in bracketed-paste markers when the program asked for them (Claude Code does), so a
    // multi-line paste lands in its input box instead of each line being submitted.
    apiCb.current?.({ paste: (text) => term.paste(pasteSafe(text)), focus: () => term.focus(), connected: () => ws.readyState === WebSocket.OPEN });
    // Your own paste (Cmd+V, the menu) goes through the same cleaning: copied text can hide control characters
    // (pastejacking). Caught before xterm's own handler on its textarea, which it would otherwise paste as it is.
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain');
      if (text == null) return;
      e.preventDefault();
      e.stopPropagation();
      term.paste(pasteSafe(text));
    };
    el.addEventListener('paste', onPaste, true);
    // Files dropped on the terminal. A native terminal types a dropped file's path; a browser never tells a page where
    // a dropped file is. So each file uploads as it would in a chat box (POST /api/uploads, saved on this Mac) and its
    // saved path is pasted at the prompt, followed by a space, nothing sent. Claude Code opens the path itself and
    // shows an image path as an image.
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // without it the browser opens the file in place of the page
      e.dataTransfer!.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const files = [...e.dataTransfer!.files];
      if (!files.length) return;
      term.focus();
      toast(files.length === 1 ? tr('xTerm.uploading', { name: files[0]!.name }) : tr('xTerm.uploadingFiles', { n: files.length }));
      void Promise.allSettled(files.map((f) => api.uploadFile(f))).then((done) => {
        const paths = done.flatMap((r) => (r.status === 'fulfilled' ? [r.value.path] : []));
        const failed = done.flatMap((r, i) => (r.status === 'rejected' ? [`${files[i]!.name}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`] : []));
        // A reconnect or leaving the tab ends this terminal while files upload. The toast still says what happened,
        // and gives the saved path, so nothing is lost without a word and the file need not be dropped again.
        const live = !disposed && ws.readyState === WebSocket.OPEN;
        if (paths.length && live) term.paste(pasteSafe(`${paths.map(shellWord).join(' ')} `));
        const problems: string[] = [];
        if (paths.length && !live) problems.push(tr('xTerm.uploadedButTheTerminal', { paths: paths.join(' ') }));
        if (failed.length) problems.push(tr('xTerm.notUploaded', { failed: failed.join(tr('common.semicolon')) }));
        if (problems.length) toast(problems.join(tr('xTerm.text')), true);
        else toast(tr('xTerm.uploadedItsPathIs'));
      });
    };
    el.addEventListener('dragover', onDragOver, true);
    el.addEventListener('drop', onDrop, true);

    const ro = new ResizeObserver(() => resize());
    ro.observe(el);
    window.addEventListener('resize', resize); // the text size follows the window even when the box does not change

    return () => {
      disposed = true;
      apiCb.current?.(null);
      clearTimeout(retryTimer);
      clearInterval(beats);
      document.removeEventListener('visibilitychange', beat);
      for (const e of TOUCH) window.removeEventListener(e, touch, { capture: true });
      ro.disconnect();
      window.removeEventListener('resize', resize);
      input.dispose();
      osc52.dispose();
      el.removeEventListener('pointerup', acted, true);
      el.removeEventListener('keydown', acted, true);
      el.removeEventListener('paste', onPaste, true);
      el.removeEventListener('dragover', onDragOver, true);
      el.removeEventListener('drop', onDrop, true);
      plainLinks.dispose();
      ws.onclose = null;
      ws.close();
      termRef.current = null;
      setDrawn(null);
      term.dispose();
    };
  }, [target, attempt]);

  useEffect(() => {
    if (focusTick > 0) termRef.current?.focus();
  }, [focusTick, target]);

  return (
    <div className="flex flex-col" style={{ position: 'relative' }} data-conn={conn}>
      <div className="tbody" ref={host} aria-label={`Terminal ${label}`} style={{ minHeight: 0 }} />
      {drawn && <TermPictures term={drawn} back={theme.background} />}
      {/* Laid over the terminal, not under it: taking space would shrink the terminal while connecting. */}
      {conn !== 'open' && (
        <div className="flex items-center gap-2 px-3 py-1.5" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, background: theme.background, color: theme.foreground, borderTop: `1px solid ${theme.selectionBackground}` }}>
          <span className="note">{conn === 'connecting' ? tr('xTerm.connectingToTheTerminal') : conn === 'retrying' ? tr('xTerm.terminalDroppedReconnecting') : tr('xTerm.terminalDisconnected')}</span>
          {conn !== 'connecting' && (
            <button className="btn sm" type="button" onClick={() => { tries.current = 0; setAttempt((n) => n + 1); }}>{tr('common.reconnect')}</button>
          )}
        </div>
      )}
      {children}
    </div>
  );
}
