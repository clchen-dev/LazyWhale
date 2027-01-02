import type { LocalToolStep, ToolKey } from '@ws/shared';

/*
 * A local tool LazyWhale knows how to set up (docs/LOCAL-TOOLS.md): one description each, in localTools.ts PRESETS. It
 * runs through the same path as a tool the user pasted (addedTools.ts); what differs is that LazyWhale installs it, and
 * that its own rules say which call runs, which waits for the user and which is refused.
 */

export interface PresetTool { name: string; description: string; inputSchema: Record<string, unknown> }
/** One answer of the tool's program, before it goes to the task. */
export interface RawAnswer { text: string; isError: boolean; content: Record<string, unknown>[] }
export interface PresetCall {
  /** Calls the program itself, past every rule: only for the preset's own fixed calls. */
  call(name: string, args?: Record<string, unknown>): Promise<RawAnswer>;
  /** The task's folder: the only place files may be taken from. */
  workdir: string | null;
  /** The task's own folder for this tool, which no session writes to. */
  folder: string;
  /** Whether the user allowed everything on this site for this task. */
  allowed(site: string): boolean;
}
export type Verdict =
  | { do: 'allow' }
  /** `payload` is what the card shows and what is compared at the run: an act that differs in any of it is another act. */
  | { do: 'ask'; site: string; summary: string; payload: Record<string, unknown> }
  /** `soft`: nothing wrong was tried (the page changed), so it is not written down as refused. */
  | { do: 'refuse'; reason: string; soft?: boolean };

export interface Preset {
  id: string;
  name: string;
  about(): string;
  /** What it keeps in the Keychain; typed in on the page as the last step of its setup. */
  key?: ToolKey;
  /** How the user gets it, and the name of the button that opens where it is. */
  keyStep?(): { text: string; button: string };
  /** The value of that key out of what was pasted, or null when it does not look like one. */
  readKey?(text: string): string | null;
  /** Ready to be started: null, else what is still missing. */
  installed(): boolean;
  install(): Promise<void>;
  /** What the user has to do before the key is asked for; null when nothing. */
  step(): LocalToolStep | null;
  /** Opens what a step's button names, on this Mac. */
  open?(what: string): Promise<void>;
  /** Before each call: what has to run on this Mac first. */
  before?(): Promise<void>;
  launch(task: string | null, folder: string): { command: string; args: string[]; env: Record<string, string> };
  /** A tool as tasks get it; null for one they do not get. */
  adapt(t: PresetTool): PresetTool | null;
  judge(c: PresetCall, tool: string, input: Record<string, unknown>): Promise<Verdict>;
  /** Makes the call the verdict was for and answers what the task may see. */
  run(c: PresetCall, tool: string, input: Record<string, unknown>, verdict: Verdict): Promise<RawAnswer>;
  /** A call that changes nothing, to see that it works. */
  test(c: PresetCall): Promise<void>;
  /** A failed start or call in words for the user; null for the usual words. */
  problem?(text: string): string | null;
}
