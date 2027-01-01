import { str, type ActionAdapter } from '../core/classify.ts';

/** Google Drive, through Claude Code's connector: creating, changing, sharing, copying or trashing a file is held. */
export const gdrive: ActionAdapter = {
  id: 'gdrive',
  classify(c) {
    if (c.kind !== 'connector' || !/google_drive/i.test(c.server)) return null;
    if (/create|update|share|trash|copy/.test(c.name)) return { cls: 'files.write', target: str(c.input.fileId ?? c.input.name) || null, summary: `Google Drive ${c.name}`, payload: str(c.input) };
    return null;
  },
  fixtures: [
    { tool: 'mcp__claude_ai_Google_Drive__share_file', input: { fileId: 'f1' }, expect: 'files.write' },
    { tool: 'mcp__claude_ai_Google_Drive__create_file', input: { name: 'x' }, expect: 'files.write' },
    { tool: 'mcp__claude_ai_Google_Drive__read_file_content', input: { fileId: 'f1' }, expect: 'allow' },
  ],
};
