// What the pets plugin (plugins/pets) and the page agree on.

/** off: not wanted (Pets off, or shown in the page); installing: Electron is being installed (the first time); missing: that did not work, `error` says why; failed: it kept stopping. */
export interface DesktopPetState { state: 'off' | 'starting' | 'running' | 'installing' | 'missing' | 'failed'; pid: number | null; error: string | null; since: string | null }

export type PetWhere = 'desktop' | 'page';

/** What a pet can show. Only `idle` is required; a pet without a state shows idle instead. */
export const PET_STATES = ['idle', 'listening', 'thinking', 'talking', 'needs-you', 'sleeping', 'happy'] as const;
/** How the page moves a pet for a state (on top of its frames). */
export const PET_MOTIONS = ['breathe', 'breathe-slow', 'lean', 'sway', 'bob', 'hop', 'shake', 'none'] as const;
export type PetMotion = (typeof PET_MOTIONS)[number];
/** What a pet can say, by moment: greetings by time of day, its states, a reply arriving, being poked, waking up. */
export const PET_SAY_KEYS = ['greet-morning', 'greet-afternoon', 'greet-evening', 'greet-night', 'idle', 'needs-you', 'needs-you-long', 'thinking', 'answered', 'poke', 'wake'] as const;
export type PetSayKey = (typeof PET_SAY_KEYS)[number];
export type PetState = (typeof PET_STATES)[number];
export const PET_SCHEMA = 'lazywhale.pet';

/** One pet as the page uses it (plugins/pets/src/pets.ts; format in docs/PETS.md). Frame URLs are ready to load. */
export interface PetInfo {
  id: string;
  name: string;
  /** Its name per language, when it has one ("LazyWhale" / "懒鲸"). */
  names: Partial<Record<'en' | 'zh', string>>;
  description: string;
  descriptions: Partial<Record<'en' | 'zh', string>>;
  source: 'built-in' | 'yours';
  /** Width and height in CSS pixels at 100%. */
  size: [number, number];
  /** Pixel art: scaled without smoothing. */
  pixelated: boolean;
  /** A color for its speech bubble's edge. */
  accent: string | null;
  states: Partial<Record<PetState, { frames: string[]; fps: number; motion: PetMotion }>>;
  /** Small idle gestures (a blink, a glance, a wave) played now and then on top of idle. */
  gestures: Record<string, { frames: string[]; fps: number }>;
  /** Where its feet stand in the frame (0-1, x and y): the shadow sits there. */
  anchor: [number, number];
  /** What it says, per language and moment. */
  say: Partial<Record<'en' | 'zh', Partial<Record<PetSayKey, string[]>>>>;
  /** Why it cannot be used; then it is listed but not offered. */
  problem: string | null;
}
/** `desktop`: the pet's own window on the desktop. */
export interface PetsView { pets: PetInfo[]; current: string; dir: string; desktop: DesktopPetState }
