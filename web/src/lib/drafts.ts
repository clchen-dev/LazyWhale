// What you typed or dictated into a box and have not sent yet, one draft per box. A box is named by a key: `chat:lazywhale`
// (the main chat), `session:<task id>` (a task's conversation), `pet`, `feedback`, `reply:<card>`, `start:<card>`,
// `reject:<action>`, `reject-all:<task>:<action ids>`, `edit:<action>` (the action card's edit box); a box's uploaded files
// sit under `<key>#files`. The box shows its draft when it
// comes back: after a tab switch, another task, a reload. Sending clears it; a draft left alone for 7 days goes.
// Kept in this browser (localStorage), shared with its other tabs. Voice text that finishes after its box went away
// lands here too (lib/voice.ts).
import { useCallback, useSyncExternalStore } from 'react';

const KEY = 'lazywhale.drafts';
const MAX_AGE = 7 * 24 * 3600_000;

interface Draft { text: string; at: number }

const fresh = (all: Record<string, Draft>): Record<string, Draft> => {
  const now = Date.now();
  const out: Record<string, Draft> = {};
  for (const [k, d] of Object.entries(all)) if (d && typeof d.text === 'string' && typeof d.at === 'number' && now - d.at < MAX_AGE) out[k] = d;
  return out;
};

function load(): Record<string, Draft> {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? fresh(parsed as Record<string, Draft>) : {};
  } catch { return {}; }
}

let drafts = load();
const subs = new Set<() => void>();
const notify = () => { for (const f of subs) f(); };

function save() {
  drafts = fresh(drafts);
  try {
    if (Object.keys(drafts).length) localStorage.setItem(KEY, JSON.stringify(drafts));
    else localStorage.removeItem(KEY);
  } catch { /* private window or full storage: the draft still lives until the page reloads */ }
}

// Another tab of this page wrote its drafts: take them, so both show the same text.
try {
  window.addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) { drafts = load(); notify(); } });
} catch { /* no window (a test) */ }

/** The box's draft; null when it has none. */
export const getDraft = (key: string): string | null => drafts[key]?.text ?? null;

/** Keeps `text` as the box's draft; null drops it. An empty string is a draft too (an edit box emptied on purpose). */
export function setDraft(key: string, text: string | null) {
  if (text === null) {
    if (!(key in drafts)) return;
    const { [key]: _gone, ...rest } = drafts;
    drafts = rest;
  } else {
    if (drafts[key]?.text === text) return;
    drafts = { ...drafts, [key]: { text, at: Date.now() } };
  }
  save();
  notify();
}

/**
 * The files already uploaded from a box (components/Attach.tsx), kept beside its text under `<key>#files` so they come
 * back with it after a tab switch or a reload, and go with it when the message is sent.
 */
export interface DraftFile { path: string; name: string; kind: 'image' | 'file'; size: number }
const filesKey = (key: string) => `${key}#files`;
export function getDraftFiles(key: string): DraftFile[] {
  try {
    const v: unknown = JSON.parse(getDraft(filesKey(key)) ?? '[]');
    return Array.isArray(v) ? v.filter((f): f is DraftFile => !!f && typeof f.path === 'string' && typeof f.name === 'string' && (f.kind === 'image' || f.kind === 'file')) : [];
  } catch { return []; }
}
export const setDraftFiles = (key: string, files: DraftFile[]) => setDraft(filesKey(key), files.length ? JSON.stringify(files) : null);

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** The box's draft (null: none) and a setter, kept across unmounts, reloads and this browser's other tabs. */
export function useDraft(key: string): [string | null, (text: string | null) => void] {
  const text = useSyncExternalStore(subscribe, () => drafts[key]?.text ?? null);
  const set = useCallback((t: string | null) => setDraft(key, t), [key]);
  return [text, set];
}
