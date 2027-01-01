// Files in a text box: paste (⌘V), drop them in or pick them with the paperclip; any kind of file (an image, a log, a
// PDF, a CSV, an archive). They upload at once (app/server/src/uploads.ts) and show above the text: an image as a
// thumbnail, any other file as a chip with its name and size. Sending adds one line per file to the message:
// `[Image: <path>]` or `[File: <path>]`. LazyWhale sees the images and the file names; a task session opens the files. In the
// chat history those lines show as the images and file chips again.
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { api, errorText } from '../api';
import { withBase } from '../lib/base';
import { getDraftFiles, setDraftFiles } from '../lib/drafts';
import { tr } from '../lib/i18n';

const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_FILE = 50 * 1024 * 1024;

interface Item { id: number; preview: string | null; name: string; size: number; kind: 'image' | 'file'; path?: string; error?: string }

let seq = 0;
const isImage = (f: File) => /^image\/(png|jpeg|gif|webp)$/.test(f.type);
export const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** An uploaded image's address on the server, from its path (…/uploads/<day>/<file>), for its thumbnail. */
const uploadUrl = (path: string) => { const m = /\/uploads\/(\d{4}-\d{2}-\d{2})\/([^/]+)$/.exec(path); return m ? withBase(`api/uploads/${m[1]}/${m[2]}`) : null; };
const revoke = (x: Item) => { if (x.preview?.startsWith('blob:')) URL.revokeObjectURL(x.preview); };

/**
 * `draft`: the box's draft key. The files already uploaded are kept with the draft (lib/drafts.ts getDraftFiles), so
 * they come back with its text after a tab switch or a reload; one still uploading when the box goes away is lost.
 */
const restore = (draft?: string): Item[] => (draft ? getDraftFiles(draft) : []).map((f) => ({ id: ++seq, preview: f.kind === 'image' ? uploadUrl(f.path) : null, name: f.name, size: f.size, kind: f.kind, path: f.path }));

export function useAttachments(draft?: string) {
  const [items, setItems] = useState<Item[]>(() => restore(draft));
  // The same box now writes another draft (another task): its files, not the last one's.
  const [forDraft, setForDraft] = useState(draft);
  if (forDraft !== draft) { setForDraft(draft); setItems(restore(draft)); }
  const [dragging, setDragging] = useState(false);
  const live = useRef(items);
  live.current = items;
  // Object URLs are the browser's memory: give them back when the box goes away.
  useEffect(() => () => live.current.forEach(revoke), []);
  useEffect(() => {
    if (draft) setDraftFiles(draft, items.filter((x) => x.path && !x.error).map((x) => ({ path: x.path!, name: x.name, kind: x.kind, size: x.size })));
  }, [draft, items]);

  const patch = (id: number, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const add = (files: File[]) => {
    for (const f of files) {
      const id = ++seq;
      const image = isImage(f);
      const item: Item = { id, preview: image ? URL.createObjectURL(f) : null, name: f.name || (image ? 'image' : 'file'), size: f.size, kind: image ? 'image' : 'file' };
      if (f.size > (image ? MAX_IMAGE : MAX_FILE)) item.error = image ? tr('图片超过 10 MB', 'The image is over 10 MB') : tr('文件超过 50 MB', 'The file is over 50 MB');
      else if (!f.size) item.error = tr('文件是空的', 'The file is empty');
      setItems((xs) => [...xs, item]);
      if (!item.error) api.uploadFile(f).then((r) => patch(id, { path: r.path, kind: r.kind }), (e) => patch(id, { error: errorText(e) }));
    }
  };
  const remove = (id: number) => setItems((xs) => { const x = xs.find((i) => i.id === id); if (x) revoke(x); return xs.filter((i) => i.id !== id); });
  const clear = () => setItems((xs) => { xs.forEach(revoke); return []; });
  const list = (l: FileList | null | undefined) => [...(l ?? [])];

  /** ⌘V with files on the clipboard. Text that comes along (a copied web page) still pastes as text. */
  const onPaste = (e: ClipboardEvent) => {
    const files = list(e.clipboardData.files);
    if (!files.length) return;
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    add(files);
  };
  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dropProps = {
    onDragOver: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); setDragging(true); },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); },
    onDrop: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); setDragging(false); add(list(e.dataTransfer.files)); },
  };
  return {
    items, dragging, onPaste, dropProps, remove, clear, add: (l: FileList | null) => add(list(l)),
    uploading: items.some((x) => !x.path && !x.error),
    failed: items.some((x) => !!x.error),
    /** The message as sent: the text, then one line per file. */
    message: (text: string) => [text, ...items.filter((x) => x.path).map((x) => `[${x.kind === 'image' ? 'Image' : 'File'}: ${x.path}]`)].filter(Boolean).join('\n'),
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

/** A paperclip. */
export const ClipIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5" />
  </svg>
);

/** A page with a folded corner, for a file that is not an image. */
const FileIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h4" />
  </svg>
);

/** The paperclip beside the mic: picks files of any kind; its tooltip says pasting and dropping work too. */
export function AttachButton({ a }: { a: Attachments }) {
  const input = useRef<HTMLInputElement>(null);
  const title = tr('添加附件：图片、日志、PDF、表格等（也可以用 ⌘V 粘贴，或直接拖入）', 'Attach files: images, logs, PDFs, spreadsheets… (or paste with ⌘V, or drop them in)');
  return (
    <>
      <button type="button" className="btn mic attach-btn" title={title} aria-label={title} onClick={() => input.current?.click()}>
        <ClipIcon />
      </button>
      <input ref={input} type="file" multiple hidden onChange={(e) => { a.add(e.target.files); e.target.value = ''; }} />
    </>
  );
}

/** What waits to go with the message: images as thumbnails, other files as chips, each with × to take it out. */
export function AttachRow({ a }: { a: Attachments }) {
  if (!a.items.length) return null;
  return (
    <div className="attach-row" aria-label={tr('随消息发送的文件', 'Files to send')}>
      {a.items.map((x) => {
        const title = x.error ? tr(`上传失败：${x.error}。点 × 移除后再发送。`, `Not uploaded: ${x.error}. Remove it with × to send.`) : x.path ? tr(`${x.name}，将随消息一起发送`, `${x.name}, goes with the message`) : tr('上传中…', 'Uploading…');
        return x.kind === 'image' && x.preview ? (
          <figure key={x.id} className={`attach ${x.error ? 'bad' : x.path ? '' : 'busy'}`} title={title}>
            <img src={x.preview} alt={x.name} />
            {!x.path && !x.error && <span className="attach-spin" aria-hidden />}
            <button type="button" className="attach-x" aria-label={tr(`移除 ${x.name}`, `Remove ${x.name}`)} onClick={() => a.remove(x.id)}>×</button>
          </figure>
        ) : (
          <span key={x.id} className={`attach-file ${x.error ? 'bad' : x.path ? '' : 'busy'}`} title={title}>
            <FileIcon />
            <span className="attach-name">{x.name}</span>
            <span className="dim">{x.error ? tr('失败', 'failed') : x.path ? fmtSize(x.size) : tr('上传中…', 'uploading…')}</span>
            <button type="button" className="attach-x" aria-label={tr(`移除 ${x.name}`, `Remove ${x.name}`)} onClick={() => a.remove(x.id)}>×</button>
          </span>
        );
      })}
    </div>
  );
}

const IMAGE_LINE = /^\[Image: (.+?\/uploads\/(\d{4}-\d{2}-\d{2})\/([0-9a-f]{12}\.(?:png|jpg|gif|webp)))\]$/;
const FILE_LINE = /^\[File: (.+?\/uploads\/(\d{4}-\d{2}-\d{2})\/([0-9a-f]{12}-([A-Za-z0-9._-]+)))\]$/;

/** A sent message split into its text, the images and the files it carried (by their lines). */
export function splitImages(text: string): { text: string; images: string[]; files: { url: string; name: string }[] } {
  const images: string[] = [];
  const files: { url: string; name: string }[] = [];
  const rest = text.split('\n').filter((l) => {
    const m = IMAGE_LINE.exec(l.trim());
    if (m) { images.push(withBase(`api/uploads/${m[2]}/${m[3]}`)); return false; }
    const f = FILE_LINE.exec(l.trim());
    if (f) { files.push({ url: withBase(`api/uploads/${f[2]}/${f[3]}`), name: f[4]! }); return false; }
    return true;
  });
  return { text: rest.join('\n').trim(), images, files };
}

/** The images of a sent message, small, then its files as chips; a click opens or downloads one. */
export function SentImages({ urls, files = [] }: { urls: string[]; files?: { url: string; name: string }[] }) {
  if (!urls.length && !files.length) return null;
  return (
    <span className="sent-imgs">
      {urls.map((u, i) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt={tr(`图片 ${i + 1}`, `Image ${i + 1}`)} loading="lazy" /></a>)}
      {files.map((f) => <a key={f.url} className="attach-file sent" href={f.url} target="_blank" rel="noreferrer" download={f.name}><FileIcon /><span className="attach-name">{f.name}</span></a>)}
    </span>
  );
}
