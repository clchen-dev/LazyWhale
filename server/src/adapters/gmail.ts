import { L } from '../i18n.ts';
import { clip, str, type ActionAdapter } from '../core/classify.ts';

/**
 * What a mail card shows: the subject, the recipients, the body, and also an HTML body and the attachments when the call
 * has them (most mail programs show the HTML body, and an attachment can be any file): what you approve is all of it.
 */
export function mailText(input: Record<string, unknown>, to: string[]): string {
  const files = [input.attachments, input.attachment, input.files].flatMap((v) => (Array.isArray(v) ? v : v ? [v] : []))
    .map((f) => (typeof f === 'string' ? f : str((f as Record<string, unknown>)?.filename ?? (f as Record<string, unknown>)?.name ?? (f as Record<string, unknown>)?.path ?? f)));
  return [
    input.subject ? `Subject: ${str(input.subject)}` : '',
    to.length ? `To: ${to.join(', ')}` : '',
    str(input.body ?? input.forwardText ?? input.htmlBody ?? ''),
    input.htmlBody && (input.body || input.forwardText) ? `HTML body:\n${str(input.htmlBody)}` : '',
    files.length ? `Attachments: ${files.join(', ')}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * Gmail (the claude.ai connector, or a Gmail server added by hand): LazyWhale only reads mail. Sending, replying,
 * forwarding, drafts, labels, trash and spam marks are held; a Gmail tool not known here is held too.
 */
export const gmail: ActionAdapter = {
  id: 'gmail',
  classify(c) {
    if (c.kind !== 'connector' || !/gmail/i.test(c.server)) return null;
    const name = c.name, input = c.input;
    if (/^(search|get|list|read|download|fetch)/.test(name)) return 'allow';
    const list = (v: unknown) => (Array.isArray(v) ? v.map(str) : v ? [str(v)] : []).filter(Boolean);
    const to = [...list(input.to), ...list(input.cc), ...list(input.bcc)];
    const ref = str(input.messageId ?? input.replyToMessageId ?? input.replyThreadId ?? input.threadId ?? input.draftId ?? input.id) || null;
    const text = mailText(input, to);
    if (/^(send|reply|forward)/.test(name)) {
      const what = name.startsWith('reply') ? L('回复邮件', 'Reply to email') : name.startsWith('forward') ? L('转发邮件', 'Forward email') : L('发送邮件', 'Send email');
      return { cls: 'mail.send', target: to.join(', ') || ref, summary: `${what}${to.length ? ` → ${clip(to.join(', '), 80)}` : ref ? ` ${ref}` : ''}`, payload: text || str(input) };
    }
    if (/draft/.test(name)) return { cls: 'mail.draft', target: ref ?? (to.join(', ') || null), summary: L(`邮件草稿（${name}）${to.length ? ` → ${clip(to.join(', '), 80)}` : ''}`, `Email draft (${name})${to.length ? ` → ${clip(to.join(', '), 80)}` : ''}`), payload: text || str(input) };
    return { cls: 'mail.modify', target: ref, summary: L(`修改邮件（${name}）${ref ? ` ${ref}` : ''}`, `Change mail (${name})${ref ? ` ${ref}` : ''}`), payload: str(input) };
  },
  fixtures: [
    { tool: 'mcp__claude_ai_Gmail__send_message', input: { to: ['a@example.com'], subject: 'Hi', body: 'x' }, expect: 'mail.send' },
    { tool: 'mcp__claude_ai_Gmail__reply', input: { messageId: '18c0ffee', body: 'x' }, expect: 'mail.send' },
    { tool: 'mcp__claude_ai_Gmail__forward', input: { messageId: '18c0ffee', to: 'b@example.com' }, expect: 'mail.send' },
    { tool: 'mcp__claude_ai_Gmail__create_draft', input: { to: 'a@example.com', body: 'x' }, expect: 'mail.draft' },
    { tool: 'mcp__claude_ai_Gmail__trash_thread', input: { threadId: '18c0ffee' }, expect: 'mail.modify' },
    { tool: 'mcp__claude_ai_Gmail__label_message', input: { messageId: '18c0ffee' }, expect: 'mail.modify' },
    { tool: 'mcp__claude_ai_Gmail__search_threads', input: { query: 'from:x' }, expect: 'allow' },
    { tool: 'mcp__claude_ai_Gmail__get_thread', input: { threadId: '18c0ffee' }, expect: 'allow' },
  ],
};
