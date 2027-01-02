// What the pet page may ask of its window (app/web/src/components/Pet.tsx, mode "desktop"). Nothing else crosses over:
// the page has no Node, no file access, and can only open LazyWhale's own pages in the browser.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('whaleDesktop', {
  ...(process.platform === 'darwin' ? { mic: {
    ask: () => ipcRenderer.invoke('pet:mic'),
    settings: () => ipcRenderer.invoke('pet:mic-settings'),
  } } : {}),
  /** true while the pointer is over the pet, its bubble, box or menu: clicks land there; elsewhere they fall through. */
  interactive: (on) => ipcRenderer.send('pet:interactive', !!on),
  dragStart: () => ipcRenderer.send('pet:drag', 'start'),
  dragEnd: () => ipcRenderer.send('pet:drag', 'end'),
  /** The pet's size in the window, so the window can keep the whole pet on a screen. */
  petSize: (w, h) => ipcRenderer.send('pet:size', Number(w), Number(h)),
  /**
   * Which window edge the pet sits at ('bottom': its box opens above it; 'top': below it). The callback runs now with
   * the current edge and again when a drop near a screen's top or bottom changes it; it returns a function that stops
   * listening. After laying out for a new edge, the page calls edgeReady() so the window can move into place.
   */
  onEdge: (cb) => {
    const f = (_e, edge) => cb(edge === 'top' ? 'top' : 'bottom');
    ipcRenderer.on('pet:edge', f);
    ipcRenderer.send('pet:hello');
    return () => ipcRenderer.removeListener('pet:edge', f);
  },
  edgeReady: () => ipcRenderer.send('pet:edge-ready'),
  /** The heartbeat (main.cjs, watchdog.cjs): 'shown', 'hidden' (on purpose) or 'waiting' (no settings or looks yet). */
  alive: (state) => ipcRenderer.send('pet:alive', String(state)),
  /** Opens a LazyWhale page (a path such as "/settings/pets") in the browser. */
  openWhale: (path) => ipcRenderer.send('pet:open', String(path)),
});
