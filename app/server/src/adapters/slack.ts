import { L } from '../i18n.ts';
import { looksLikeWrite, str, type ActionAdapter } from '../core/classify.ts';

/** Slack, through Claude Code's Slack connector: posts, DMs, reactions and canvases are held; reads and drafts pass. */
export const slack: ActionAdapter = {
  id: 'slack',
  classify(c) {
    if (c.kind !== 'connector' || !/slack/i.test(c.server)) return null;
    const name = c.name, input = c.input;
    // A draft is not sent. Other reads (search, read, get, list) pass; a name that sounds like neither falls through.
    if (/send_message_draft/.test(name) || (!looksLikeWrite(name) && /(^|_)(search|read|get|list)(_|$)/.test(name))) return 'allow';
    const ch = str(input.channel_id ?? input.channel);
    const dm = /^[DU]/.test(ch);
    if (/send_message|schedule_message/.test(name)) {
      return { cls: dm ? 'chat.dm' : 'chat.post', target: ch + (input.thread_ts ? `/${str(input.thread_ts)}` : ''), summary: L(`${dm ? '私信' : '在频道发消息'} ${ch}`, `${dm ? 'DM to' : 'Post in channel'} ${ch}`), payload: str(input.message ?? input.text) };
    }
    if (/reaction/.test(name)) return { cls: 'chat.react', target: ch + (input.message_ts ? `/${str(input.message_ts)}` : ''), summary: L(`添加表情 ${str(input.emoji ?? input.reaction ?? input.name)}`, `Add reaction ${str(input.emoji ?? input.reaction ?? input.name)}`), payload: str(input) };
    if (/canvas/.test(name)) return { cls: 'chat.canvas', target: ch || null, summary: 'Slack canvas', payload: str(input) };
    return looksLikeWrite(name) ? { cls: 'unknown.write', target: null, summary: `Slack ${name}`, payload: str(input) } : null;
  },
  fixtures: [
    { tool: 'mcp__claude_ai_Slack__slack_send_message', input: { channel_id: 'C0123ABCD', message: 'hello' }, expect: 'chat.post' },
    { tool: 'mcp__claude_ai_Slack__slack_send_message', input: { channel_id: 'C0123ABCD', thread_ts: '1.2', message: 'in thread' }, expect: 'chat.post' },
    { tool: 'mcp__claude_ai_Slack__slack_send_message', input: { channel_id: 'D0123ABCD', message: 'hi' }, expect: 'chat.dm' },
    { tool: 'mcp__claude_ai_Slack__slack_schedule_message', input: { channel_id: 'U0123ABCD', message: 'later' }, expect: 'chat.dm' },
    { tool: 'mcp__claude_ai_Slack__slack_add_reaction', input: { channel_id: 'C0123ABCD', name: 'eyes' }, expect: 'chat.react' },
    { tool: 'mcp__claude_ai_Slack__slack_update_canvas', input: { canvas_id: 'F1' }, expect: 'chat.canvas' },
    { tool: 'mcp__claude_ai_Slack__slack_create_conversation', input: { name: 'x' }, expect: 'unknown.write' },
    { tool: 'mcp__claude_ai_Slack__slack_reply_to_thread', input: { channel_id: 'C0123ABCD', text: 'x' }, expect: 'unknown.write', note: '"thread" contains "read": a write word wins' },
    { tool: 'mcp__claude_ai_Slack__slack_read_thread', input: { channel_id: 'C0123ABCD' }, expect: 'allow' },
    { tool: 'mcp__claude_ai_Slack__slack_search_public', input: { query: 'x' }, expect: 'allow' },
    { tool: 'mcp__claude_ai_Slack__slack_send_message_draft', input: { channel_id: 'C0123ABCD', message: 'draft' }, expect: 'allow' },
  ],
};
