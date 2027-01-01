// What the voice plugin (plugins/voice) and the page agree on.

/** The speech recognizers of voice input: whisper.cpp, and Qwen3-ASR (plugins/voice/src/). */
export type VoiceEngine = 'whisper' | 'qwen';
/** One saved voice recording (plugins/voice/src/voiceRecordings.ts): the audio stays on this Mac; this is what came of it. */
export interface VoiceRecording {
  id: string; at: string; mime: string; ext: string; bytes: number; task: string | null;
  /** What the recognizer heard, the cleaned-up text, or why recognition failed; null until known. */
  raw: string | null; text: string | null; error: string | null;
  /** Your own correction, when you inserted that instead of the text shown. */
  edited?: string | null;
  /** How long recognition took, and how many times it ran. */
  ms: number | null; tries: number;
  /** Which recognizer wrote `raw` (none on a recording from before there were two), and why whisper did although Qwen3-ASR was picked. */
  engine?: VoiceEngine; fallback?: string | null;
}

/** Where dictated text goes: a task's terminal, a box that talks to LazyWhale, or the text of an outgoing message being edited. */
export type VoiceTarget = 'terminal' | 'chat' | 'draft';
/** How LazyWhale's own download of Qwen3-ASR goes. */
export interface QwenInstall { state: 'idle' | 'running' | 'failed'; percent: number; error: string | null }
/** What the page shows about voice input: whether it works, what is missing, and the configuration in use. */
export interface VoiceStatus {
  enabled: boolean; ready: boolean; polish: boolean; missing: string[]; model: string; lang: string; polishModel: string; vad: boolean; better: string | null;
  /** All that is missing is a model LazyWhale downloads by itself: the mic can be pressed, which starts that. */
  downloads: boolean;
  /** The recognizer in use, and Qwen3-ASR's state: whether this Mac can run it, what it still needs (empty: installed), whether LazyWhale can get it, and how that goes. */
  engine: VoiceEngine; qwen: { supported: boolean; missing: string[]; model: string; canInstall: boolean; install: QwenInstall };
}
/** What a recognition gives back. `fallback`: why whisper did it although Qwen3-ASR is picked. `polish`: whether the page should ask for the cleaned-up text next. */
export interface VoiceHeard { text: string; ms: number; id: string; engine: VoiceEngine; fallback: string | null; polish: boolean }

/** The voice dictionary (plugins/voice/src/voiceDict.ts): the team's own words, so voice input spells them right. */
export type DictKind = 'product' | 'service' | 'tool' | 'tech' | 'concept' | 'tenant' | 'person' | 'project' | 'other';
export type DictSource = 'repo' | 'jira' | 'confluence' | 'slack' | 'you';
export interface DictEntry {
  /** How it is typed. */
  term: string;
  kind: DictKind;
  /** How a recognizer writes it wrongly when it is said in English. */
  heard: string[];
  /** The Chinese word colleagues use for it, if any (tenant → 租户). */
  zh: string | null;
  /** How a Chinese recognizer writes the English word said inside Chinese. */
  zhHeard: string[];
  /** How often it came up in the sources. */
  count: number;
  sources: DictSource[];
  /** Starred in Settings → Voice input (or added by you): always in the recognizer's prompt, first. */
  pinned?: boolean;
}
export interface DictStatus {
  /** The list in use (saved after review). */
  active: { count: number; approvedAt: string; builtAt: string | null } | null;
  /** A new list waiting for review; `collected`: how much each source gave. */
  draft: { count: number; builtAt: string; collected: Record<string, number> } | null;
  build: { state: 'idle' | 'running' | 'done' | 'failed'; step: string | null; startedAt: string | null; finishedAt: string | null; error: string | null };
  /** The folder holding dictionary.en.json, dictionary.zh.json and the draft. */
  dir: string;
}
