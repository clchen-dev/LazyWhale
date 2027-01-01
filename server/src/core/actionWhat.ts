import type { ActionVerb, ActionWhat } from '@ws/shared';

/*
 * What an action does, as a fixed verb and its object: the first line of a card ("Approve · web-platform #3565").
 * Worked out from what the gate already keeps of the action (its class, tool, target and command), each time it is
 * shown, so nothing new is stored and an old card reads the same way. The class decides most of it; where one class
 * covers several acts (a review that requests changes or only comments, a PR edit that closes it or adds a reviewer)
 * the command tells them apart. Levels and counting stay per class: this is only how the card reads.
 */

export interface WhatInput {
  class: string; tool: string; target: string | null; command: string | null; payload: string;
  /** The PR's URL when the gate has looked it up (prFollow), and the target's link when there is one. */
  pr?: string | null; targetUrl?: string | null;
  /** Names for Slack ids (a channel id to "#name", a user id to a person). */
  names: (s: string) => string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** A person or a channel as the page names it, without the words around it ("和 X 的私信", "DM with X", "@X"). */
const who = (s: string) => clip(s.replace(/^和 (.+) 的私信$/, '$1').replace(/^DM with (.+)$/i, '$1').replace(/^@/, '').trim(), 48);
const what = (verb: ActionVerb, object: string, url: string | null = null, extra: string | null = null): ActionWhat => ({ verb, object: object || '?', url, extra });

/** The repo of a PR action, short ("web-platform"): from the PR's URL, a --repo flag, or an API path. */
function repoOf(a: WhatInput): { slug: string; short: string } | null {
  // `pr` is kept as "owner/repo#12" (prFollow); a full URL is read too.
  const slug = /^([\w.-]+\/[\w.-]+)#\d+$/.exec(a.pr ?? '')?.[1]
    ?? /github\.com\/([\w.-]+\/[\w.-]+)\/pull\//.exec(a.pr ?? '')?.[1]
    ?? /(?:--repo|-R)[ =]["']?([\w.-]+\/[\w.-]+)/.exec(a.command ?? '')?.[1]
    ?? /\brepos\/([\w.-]+\/[\w.-]+)\//.exec(a.command ?? '')?.[1]
    ?? null;
  return slug ? { slug, short: slug.split('/')[1]! } : null;
}
/** "repo #12" with its link; "#12" alone when the command names no repo (it then depends on the folder it ran in). */
function pr(a: WhatInput, verb: ActionVerb, extra: string | null = null): ActionWhat {
  const n = /^\d+$/.test(a.target ?? '') ? a.target! : /(?:#|\/pull\/)(\d+)$/.exec(a.pr ?? '')?.[1] ?? /\bpulls\/(\d+)\b/.exec(a.command ?? '')?.[1] ?? (a.target ?? '?');
  const r = repoOf(a);
  const url = r && /^\d+$/.test(n) ? `https://github.com/${r.slug}/pull/${n}` : /^https:\/\//.test(a.pr ?? '') ? a.pr! : a.targetUrl ?? null;
  return what(verb, r ? `${r.short} #${n}` : `#${n}`, url, extra);
}

/**
 * The command of a Bash action. `command` is only filled when the card's content was taken out of it (a --body-file,
 * a push's commits); otherwise the command is the content itself.
 */
export const commandOf = (a: { tool?: string; command: string | null; payload: string }) => a.command ?? (!a.tool || a.tool === 'Bash' ? a.payload : '');
/** `gh pr close`: kept in the comment class for its level, but it closes the PR; it is no review of it. */
export const isPrClose = (a: { tool?: string; command: string | null; payload: string }) => /\bgh\s+pr\s+(\w+)/.exec(commandOf(a))?.[1] === 'close';

export function actionWhat(input: WhatInput): ActionWhat {
  const cmd = commandOf(input);
  const a = { ...input, command: cmd };
  const tool = a.tool.split('__').pop() ?? a.tool;
  const url = a.targetUrl ?? null;
  switch (a.class) {
    case 'code.approve': return pr(a, 'approve');
    case 'code.review': return pr(a, /\s(--request-changes|-r)(\s|$)/.test(cmd) || /event=["']?REQUEST_CHANGES/i.test(cmd) ? 'request_changes' : 'review_comment');
    case 'code.comment': return pr(a, isPrClose(a) ? 'pr_close' : 'pr_comment');
    case 'code.edit': {
      if (/\bgh\s+pr\s+reopen\b/.test(cmd)) return pr(a, 'pr_reopen');
      if (/\bgh\s+pr\s+ready\b/.test(cmd)) return pr(a, 'pr_ready');
      const who = [...cmd.matchAll(/--add-reviewer[ =]["']?([\w,.@/-]+)/g)].map((m) => m[1]).join(', ');
      if (who) return pr(a, 'pr_reviewers', who);
      const parts = [/--title\b/.test(cmd) ? 'title' : '', /--body(-file)?\b/.test(cmd) ? 'body' : '', /--base\b/.test(cmd) ? 'base' : '', /--add-label\b/.test(cmd) ? 'labels' : ''].filter(Boolean).join(', ');
      return pr(a, 'pr_edit', parts || null);
    }
    case 'code.open': {
      const r = repoOf(a);
      const head = /--head[ =]["']?([\w./:-]+)/.exec(cmd)?.[1];
      // The target is "owner/repo:base" (adapters/github.ts); the repository is already the object.
      const base = (a.target ?? '').replace(/^[\w.-]+\/[\w.-]+:/, '') || '?';
      return what('pr_open', r?.short ?? 'PR', null, `${head ? `${head} ` : ''}→ ${base}`);
    }
    case 'code.push': case 'code.push.own': case 'code.push.force': {
      const branch = (a.target ?? '').replace(/^[^:]*:/, '').replace(/^refs\/heads\//, '') || (a.target ?? '?');
      // The gate puts the repository before the branch ("owner/repo:branch", core/explicit.ts pushFacts).
      const repo = /^[\w.-]+\/([\w.-]+):/.exec(a.target ?? '')?.[1] ?? null;
      return what(a.class === 'code.push.force' ? 'force_push' : 'push', branch, url, repo);
    }
    case 'code.issue': return what('issue', repoOf(a)?.short ?? 'GitHub', url);
    case 'code.api': return what('code_api', a.target ?? 'GitHub', url, /(?:-X|--method)[ =]?(\w+)/.exec(cmd)?.[1]?.toUpperCase() ?? null);
    case 'chat.post': {
      const [channel, thread] = (a.target ?? '').split('/');
      const name = who(a.names(channel ?? '')) || '?';
      return what(thread && thread !== 'dm' ? 'reply_thread' : 'post', name, url);
    }
    case 'chat.dm': return what('dm', who(a.names((a.target ?? '').split('/')[0] ?? '')) || '?', url);
    case 'chat.react': return what('react', a.names((a.target ?? '').split('/')[0] ?? '') || '?', url);
    case 'chat.canvas': return what('canvas', a.names(a.target ?? '') || 'Slack', url);
    case 'mail.send': return what(/^reply/i.test(tool) ? 'mail_reply' : /^forward/i.test(tool) ? 'mail_forward' : 'mail_send', a.target ?? '?', url, /^Subject: (.+)$/m.exec(a.payload)?.[1]?.slice(0, 80) ?? null);
    case 'mail.draft': return what('mail_draft', a.target ?? '?', url, /^Subject: (.+)$/m.exec(a.payload)?.[1]?.slice(0, 80) ?? null);
    case 'mail.modify': return what('mail_modify', a.target ?? '?', url);
    case 'ticket.comment': return what('ticket_comment', a.target ?? '?', url);
    case 'ticket.transition': return what('ticket_transition', a.target ?? '?', url, /\bto ([^(\n]{2,40}?)(?:\s*\(|$)/m.exec(a.payload)?.[1]?.trim().replace(/^/, '→ ') ?? null);
    case 'ticket.edit': return what('ticket_edit', a.target ?? '?', url);
    case 'ticket.create': return what('ticket_create', a.target ?? 'Jira', url, clip(a.payload.split('\n')[0] ?? '', 70) || null);
    case 'ticket.link': return what('ticket_link', a.target ?? '?', url);
    case 'ticket.worklog': return what('ticket_worklog', a.target ?? '?', url);
    case 'ticket.api': return what('ticket_api', a.target ?? 'Jira', url);
    case 'doc.write': return what(/comment/i.test(tool) ? 'doc_comment' : 'doc_write', a.target || 'Confluence', url);
    case 'ci.land': return what('land', a.target ?? '?', url);
    case 'ci.retry': return what('retry_job', a.target ?? '?', url);
    case 'page.publish': return what('page_publish', a.target ?? 'artifact', url);
    case 'files.write': return what('files_write', a.target ?? '?', url);
    case 'api.write': return what('api_write', a.target ?? tool, url);
    case 'tool.call': return what('tool_call', a.target ?? tool, url);
    case 'unknown.write': return what('unknown_write', tool, url);
    case 'system.config': return what('config_change', a.target ?? 'LazyWhale', url);
    case 'stack.force': return what('stack_force', a.target ?? '?', url);
    default: return what('other', a.target ?? a.class, url);
  }
}
