export interface ParsedNote { subject: string; new: string[]; changed: string[]; fixed: string[]; after: string[]; internal: string[]; plain: string[] }
export const SECTIONS: [string, string][];
export const FORMAT: string;
export function parseNote(message: string): ParsedNote;
export function lint(message: string): string[];
