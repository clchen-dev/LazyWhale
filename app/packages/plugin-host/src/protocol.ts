import type { LanguageFile } from '@lazywhale/language';
import type { Caller, Env, Json, Manifest, StopReason } from '@lazywhale/plugin-sdk';

/* What the server and the extension host say to each other, one JSON message at a time (child_process IPC). */

/** The settings and configuration a plugin's manifest names, as they are now. */
export interface Values { settings: Record<string, Json>; config: Record<string, Json> }
export interface HostedPlugin { id: string; dir: string; main: string; dataDir: string; manifest: Manifest; /** Its texts by language. */ languages: Record<string, LanguageFile>; values: Values }
export type CallKind = 'command' | 'tool' | 'schedule' | 'executor' | 'connector';
export interface WireError { message: string; code?: number; data?: { [k: string]: Json } }

export type ToHost =
  | { t: 'init'; env: Env; plugins: HostedPlugin[] }
  | { t: 'activate'; id: number; plugin: string }
  | { t: 'deactivate'; id: number; plugin: string; why: StopReason }
  | { t: 'call'; id: number; plugin: string; kind: CallKind; name: string; args: unknown; caller?: Caller }
  | { t: 'reply'; id: number; ok?: unknown; err?: WireError }
  /** The answer to this call is no longer wanted. */
  | { t: 'cancel'; id: number }
  | { t: 'event'; name: 'tasks' | 'settings'; env: Env; /** With `settings`: every plugin's values. */ values?: Record<string, Values> }
  | { t: 'ping'; n: number };

export type FromHost =
  | { t: 'ready' }
  /** It starts on this call now: after a crash, calls that only waited in line are not blamed. */
  | { t: 'begin'; id: number }
  | { t: 'reply'; id: number; ok?: unknown; err?: WireError }
  | { t: 'api'; id: number; plugin: string; method: string; args: unknown[] }
  /** It no longer waits for this `api` call. */
  | { t: 'api-cancel'; id: number }
  | { t: 'log'; plugin: string; level: 'info' | 'warn' | 'error'; text: string; data?: { [k: string]: unknown }; /** The call it was written in, and the task that call was for. */ call?: string; task?: string | null }
  /** An exception nothing caught. The host goes on; the plugin is named when the stack shows it. */
  | { t: 'uncaught'; plugin: string | null; text: string }
  | { t: 'pong'; n: number };

/** The largest message a plugin may send or be answered with. */
export const MAX_MESSAGE = 4 * 1024 * 1024;
