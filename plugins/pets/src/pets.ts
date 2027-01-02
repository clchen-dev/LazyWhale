import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { PET_MOTIONS, PET_SAY_KEYS, PET_SCHEMA, PET_STATES, type PetInfo, type PetMotion, type PetState, type PetsView } from '@lazywhale/pets-contract';
import type { FileOut } from '@lazywhale/plugin-sdk';
import { ctx } from './host.ts';

const isLanguageCode = (s: string) => /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(s);

/*
 * Pets (beta; Settings → Pets; docs/PETS.md): a small character on the LazyWhale page you talk to LazyWhale through.
 * A pet is a folder, like a UI style: pet.json and its frames. Nothing in the code names a pet, so adding one is adding
 * a folder:
 * - built-in ones in the repo's pets/ (config.ui.petsBuiltinDir, drawn by scripts/pets.py), your own in
 *   config.ui.petsDir (dataDir/pets); one of yours with the same id replaces the built-in one.
 * - pet.json: { schema: "lazywhale.pet", version: 1, id, name, description, order, size: [w, h], pixelated, accent,
 *   states: { idle: { frames: ["idle-1.svg", …], fps }, listening, thinking, talking, "needs-you", sleeping } }.
 *   Only idle is required; the page shows idle for a state a pet does not have.
 * - Frames are SVG, PNG, WebP or GIF files in the folder, at most 512 kB each and 60 in all. LazyWhale serves them
 *   (the command `frame`) with a sandbox policy, so a script in an SVG never runs on its page.
 * - A pet that cannot be read (bad JSON, a missing frame, a wrong type) is listed with its problem and not offered.
 */

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const MAX_FRAME = 512 * 1024;
const MAX_FRAMES = 60;
export const FALLBACK = 'lazywhale';
const frameUrl = (pet: string, file: string) => `api/plugins/lazywhale.pets/file/frame?pet=${pet}&file=${file}`;

/** order: where the look stands in the list (pet.json `order`, lower first); a look without one comes after, by name. */
interface Raw { info: PetInfo; dir: string; files: Set<string>; order: number }

function read(dir: string, folder: string, source: PetInfo['source']): Raw {
  const blank: PetInfo = { id: folder, name: folder, names: {}, description: '', descriptions: {}, source, size: [96, 96], pixelated: false, accent: null, states: {}, gestures: {}, anchor: [0.5, 0.95], say: {}, problem: null };
  const fail = (problem: string): Raw => ({ info: { ...blank, problem }, dir, files: new Set(), order: Infinity });
  let j: Record<string, unknown>;
  try { j = JSON.parse(readFileSync(join(dir, 'pet.json'), 'utf8')) as Record<string, unknown>; } catch (e) { return fail(`pet.json: ${(e as Error).message}`); }
  // A pet made before the format had this name says "moss.pet".
  if ((j.schema !== PET_SCHEMA && j.schema !== 'moss.pet') || j.version !== 1) return fail(`pet.json must say "schema": "${PET_SCHEMA}", "version": 1`);
  const id = typeof j.id === 'string' ? j.id : folder;
  if (!ID.test(id)) return fail(`id "${id}": use lowercase letters, digits and dashes`);
  const size = Array.isArray(j.size) && j.size.length === 2 && j.size.every((n) => typeof n === 'number' && n >= 16 && n <= 400) ? j.size as [number, number] : [96, 96] as [number, number];
  const accent = typeof j.accent === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(j.accent) ? j.accent : null;
  const states: PetInfo['states'] = {};
  const files = new Set<string>();
  const raw = (j.states ?? {}) as Record<string, { frames?: unknown; fps?: unknown }>;
  for (const [name, st] of Object.entries(raw)) {
    if (!(PET_STATES as readonly string[]).includes(name)) return fail(`state "${name}": the states are ${PET_STATES.join(', ')}`);
    const frames = Array.isArray(st?.frames) ? st.frames : [];
    if (!frames.length) return fail(`state "${name}" has no frames`);
    for (const f of frames) {
      if (typeof f !== 'string' || !FILE.test(f) || !TYPES[extname(f).toLowerCase()]) return fail(`frame "${String(f)}": an SVG, PNG, WebP or GIF file in the pet's folder`);
      const path = join(dir, f);
      if (!existsSync(path)) return fail(`frame "${f}" is missing`);
      if (statSync(path).size > MAX_FRAME) return fail(`frame "${f}" is over 512 kB`);
      files.add(f);
    }
    const fps = typeof st.fps === 'number' && st.fps > 0 && st.fps <= 24 ? st.fps : 2;
    const motion = (PET_MOTIONS as readonly string[]).includes(String((st as { motion?: unknown }).motion)) ? (st as { motion: PetMotion }).motion : name === 'idle' ? 'breathe' : 'none';
    states[name as PetState] = { frames: frames.map((f) => frameUrl(id, f as string)), fps, motion };
  }
  // Small idle gestures: any names, the same rules as states.
  const gestures: PetInfo['gestures'] = {};
  for (const [name, g] of Object.entries((j.gestures ?? {}) as Record<string, { frames?: unknown; fps?: unknown }>)) {
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(name)) return fail(`gesture "${name}": lowercase letters, digits and dashes`);
    const frames = Array.isArray(g?.frames) ? g.frames : [];
    if (!frames.length) return fail(`gesture "${name}" has no frames`);
    for (const f of frames) {
      if (typeof f !== 'string' || !FILE.test(f) || !TYPES[extname(f).toLowerCase()]) return fail(`frame "${String(f)}": an SVG, PNG, WebP or GIF file in the pet's folder`);
      if (!existsSync(join(dir, f))) return fail(`frame "${f}" is missing`);
      if (statSync(join(dir, f)).size > MAX_FRAME) return fail(`frame "${f}" is over 512 kB`);
      files.add(f);
    }
    gestures[name] = { frames: frames.map((f) => frameUrl(id, f as string)), fps: typeof g.fps === 'number' && g.fps > 0 && g.fps <= 24 ? g.fps : 6 };
  }
  // What it says: per language, per moment, short lines only.
  const say: PetInfo['say'] = {};
  for (const lang of Object.keys(j.say ?? {}).filter(isLanguageCode)) {
    const table = ((j.say ?? {}) as Record<string, Record<string, unknown>>)[lang];
    if (!table) continue;
    const out: Record<string, string[]> = {};
    for (const key of PET_SAY_KEYS) {
      const lines = Array.isArray(table[key]) ? (table[key] as unknown[]).filter((l): l is string => typeof l === 'string' && !!l.trim()).map((l) => l.trim().slice(0, 140)).slice(0, 50) : [];
      if (lines.length) out[key] = lines;
    }
    say[lang] = out;
  }
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const perLang = (v: unknown, max: number) => {
    const o = (v ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).filter(isLanguageCode).map((l) => [l, text(o[l], max)]).filter(([, x]) => x)) as Record<string, string>;
  };
  const anchor = Array.isArray(j.anchor) && j.anchor.length === 2 && j.anchor.every((n) => typeof n === 'number' && n >= 0 && n <= 1) ? j.anchor as [number, number] : [0.5, 0.95] as [number, number];
  if (!states.idle) return fail('a pet needs at least the "idle" state');
  if (files.size > MAX_FRAMES) return fail(`${files.size} frames; at most ${MAX_FRAMES}`);
  return {
    info: { id, name: text(j.name, 40) ?? id, names: perLang(j.names, 40), description: text(j.description, 200) ?? '', descriptions: perLang(j.descriptions, 200), source, size, pixelated: j.pixelated === true, accent, states, gestures, anchor, say, problem: null },
    dir, files, order: typeof j.order === 'number' && Number.isFinite(j.order) ? j.order : Infinity,
  };
}

function scan(root: string, source: PetInfo['source']): Raw[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && ID.test(d.name) && existsSync(join(root, d.name, 'pet.json')))
    .map((d) => read(join(root, d.name), d.name, source));
}

/** Every pet, yours replacing a built-in one of the same id. Read fresh each time (a few small files). */
function load(): Map<string, Raw> {
  const out = new Map<string, Raw>();
  for (const r of [...scan(ctx.config.get<string>('ui.petsBuiltinDir'), 'built-in'), ...scan(ctx.config.get<string>('ui.petsDir'), 'yours')]) out.set(r.info.id, r);
  return out;
}

/** Built-in looks first, in their `order`, then yours; ties by name. */
export function list(): Omit<PetsView, 'desktop'> {
  const all = [...load().values()].sort((a, b) => (a.info.source !== b.info.source ? (a.info.source === 'built-in' ? -1 : 1) : a.order !== b.order ? (a.order < b.order ? -1 : 1) : a.info.name.localeCompare(b.info.name)))
    .map((r) => r.info);
  return { pets: all, current: current(), dir: ctx.config.get<string>('ui.petsDir') };
}

/** The pet in use: the chosen one if it works, else LazyWhale (the default; also for a look that is gone), else the first that works. */
export function current(): string {
  const all = load();
  const ok = (id: string) => !!all.get(id) && !all.get(id)!.info.problem;
  const want = ctx.settings.get<string>('pet');
  if (ok(want)) return want;
  if (ok(FALLBACK)) return FALLBACK;
  return [...all.values()].find((r) => !r.info.problem)?.info.id ?? FALLBACK;
}

/** One frame file of a pet, if the pet lists it. */
export function frame(id: unknown, file: unknown): FileOut | null {
  if (typeof id !== 'string' || typeof file !== 'string' || !ID.test(id) || !FILE.test(file)) return null;
  const r = load().get(id);
  if (!r || r.info.problem || !r.files.has(file)) return null;
  return { file: join(r.dir, file), type: TYPES[extname(file).toLowerCase()]!, cache: true };
}
