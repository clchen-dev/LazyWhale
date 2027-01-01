import { L } from '../i18n.ts';
import { clip, str, type ActionAdapter } from '../core/classify.ts';

/** Jira and Confluence, through Claude Code's Atlassian connector. Reads pass; every write is held. */
export const atlassian: ActionAdapter = {
  id: 'atlassian',
  classify(c) {
    if (c.kind !== 'connector' || !/atlassian/i.test(c.server)) return null;
    const name = c.name, input = c.input;
    if (/^(get|search|lookup|fetch|atlassianUserInfo)/.test(name)) return 'allow';
    const key = str(input.issueIdOrKey ?? input.issueKey ?? input.pageId ?? input.key) || null;
    const jira = { adapter: 'jira' };
    if (name === 'addCommentToJiraIssue') return { ...jira, cls: 'ticket.comment', target: key, summary: L(`Jira 评论 ${key}`, `Jira comment on ${key}`), payload: str(input.commentBody ?? input.body) };
    if (name === 'transitionJiraIssue') return { ...jira, cls: 'ticket.transition', target: key, summary: L(`Jira 状态变更 ${key}`, `Jira transition of ${key}`), payload: str(input.transition ?? input) };
    if (name === 'editJiraIssue') return { ...jira, cls: 'ticket.edit', target: key, summary: L(`修改 Jira ${key}`, `Edit Jira ${key}`), payload: str(input.fields ?? input) };
    if (name === 'createJiraIssue') return { ...jira, cls: 'ticket.create', target: str(input.projectKey) || null, summary: L(`创建 Jira：${clip(str(input.summary), 80)}`, `Create Jira: ${clip(str(input.summary), 80)}`), payload: `${str(input.summary)}\n\n${str(input.description)}` };
    if (name === 'createIssueLink') return { ...jira, cls: 'ticket.link', target: key, summary: L(`Jira 关联 ${str(input.inwardIssue)} ↔ ${str(input.outwardIssue)}`, `Jira link ${str(input.inwardIssue)} ↔ ${str(input.outwardIssue)}`), payload: str(input) };
    if (name === 'addWorklogToJiraIssue') return { ...jira, cls: 'ticket.worklog', target: key, summary: L(`Jira 登记工时 ${key}`, `Jira worklog on ${key}`), payload: str(input) };
    if (/Confluence/.test(name)) return { adapter: 'confluence', cls: 'doc.write', target: key, summary: `Confluence ${name.replace(/^(create|update)Confluence/, '')} ${key ?? ''}`, payload: str(input.body ?? input.commentBody ?? input) };
    if (/^(create|update|add|edit|delete|transition)/.test(name)) return { adapter: null, cls: 'unknown.write', target: key, summary: `Atlassian ${name}`, payload: str(input) };
    // Anything else falls through: the core holds it when its name sounds like a write (fail closed).
    return null;
  },
  fixtures: [
    { tool: 'mcp__claude_ai_Atlassian__addCommentToJiraIssue', input: { issueIdOrKey: 'INC-1', commentBody: 'x' }, expect: 'ticket.comment' },
    { tool: 'mcp__claude_ai_Atlassian__transitionJiraIssue', input: { issueIdOrKey: 'INC-1', transition: { id: '31' } }, expect: 'ticket.transition' },
    { tool: 'mcp__claude_ai_Atlassian__editJiraIssue', input: { issueIdOrKey: 'INC-1', fields: { summary: 'x' } }, expect: 'ticket.edit' },
    { tool: 'mcp__claude_ai_Atlassian__createJiraIssue', input: { projectKey: 'PI', summary: 'x', description: 'y' }, expect: 'ticket.create' },
    { tool: 'mcp__claude_ai_Atlassian__createIssueLink', input: { inwardIssue: 'INC-1', outwardIssue: 'INC-2' }, expect: 'ticket.link' },
    { tool: 'mcp__claude_ai_Atlassian__addWorklogToJiraIssue', input: { issueIdOrKey: 'INC-1' }, expect: 'ticket.worklog' },
    { tool: 'mcp__claude_ai_Atlassian__updateConfluencePage', input: { pageId: '123', body: 'x' }, expect: 'doc.write' },
    { tool: 'mcp__claude_ai_Atlassian__createConfluenceFooterComment', input: { pageId: '123', body: 'x' }, expect: 'doc.write' },
    { tool: 'mcp__claude_ai_Atlassian__createCompassComponent', input: { name: 'x' }, expect: 'unknown.write' },
    { tool: 'mcp__claude_ai_Atlassian__getJiraIssue', input: { issueIdOrKey: 'INC-1' }, expect: 'allow' },
    { tool: 'mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql', input: { jql: 'x' }, expect: 'allow' },
  ],
};
