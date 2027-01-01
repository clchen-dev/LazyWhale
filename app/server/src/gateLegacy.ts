import { L } from './i18n.ts';
import { ME } from './config.ts';
import { deployWords, isDeployHost, isRetry } from './core/deployHost.ts';
import { ghApiPath, ghApiReview, ghBody, newPr } from './adapters/github.ts';
import { mailText } from './adapters/gmail.ts';
import { grafanaWrite } from './adapters/grafana.ts';
import { ALLOW, clip, str, type Classified } from './core/classify.ts';
import { ceilingOf, neutral } from './core/actions.ts';

/*
 * The gate's classifier from before the action adapters (app/server/src/adapters/), kept only for shadow mode
 *: while `gate.classifier` is "legacy" it still decides, and every call is
 * also classified by the adapters and the two answers are compared (core/gateShadow.ts). Its old class names are
 * mapped to the neutral ones (core/actions.ts LEGACY) before anything else sees them. Deleted at the switch.
 */

const allow = ALLOW;
type Legacy = Omit<Classified, 'adapter'>;

/** The legacy answer in today's shape: neutral class, the adapter the old name implied, the neutral ceiling. */
export function classifyLegacy(tool: string, input: Record<string, unknown>, cwd?: string): Classified {
  const c = legacyClassify(tool, input, cwd);
  if (c.decision === 'allow') return ALLOW;
  const n = neutral(c.actionClass);
  if (!n) throw new Error(`legacy class ${c.actionClass} has no neutral name`);
  return { ...c, actionClass: n.cls, adapter: n.adapter, ceiling: c.decision === 'refuse' ? 'L0' : ceilingOf(n.cls) };
}

/** Classifies one tool call. Anything that isn't an outward write is allowed. */
function legacyClassify(tool: string, input: Record<string, unknown>, cwd?: string): Legacy {
  const gate = (actionClass: string, target: string | null, summary: string, payload: string): Legacy => {
    // A gh command that sends text: what you review is that text; the command is kept beside it.
    const body = tool === 'Bash' && /(^|[;&|(`]\s*)gh\s/m.test(payload) ? ghBody(payload, cwd) : null;
    return { decision: 'gate', actionClass, target, summary, payload: body ?? payload, ceiling: 'L1', ...(body !== null ? { command: payload } : {}) };
  };
  const refuse = (actionClass: string, reason: string): Legacy =>
    ({ decision: 'refuse', actionClass, target: null, summary: reason, payload: '', ceiling: 'L0', reason });

  if (tool.startsWith('mcp__')) {
    const name = tool.split('__').pop() ?? '';
    // The server by name in any case: a user-level server named `atlassian` is the same system as claude.ai's `Atlassian`.
    const server = tool.split('__').slice(1, -1).join('__');
    // Grafana: only what is known to read goes through (adapters/grafana.ts).
    const changes = grafanaWrite(server, name, input);
    if (changes) return gate('grafana.write', str(input.uid ?? input.title ?? input.path ?? input.name) || null, changes, str(input));
    if (/slack/i.test(server)) {
      if (/send_message_draft|search|read|get_|list_/.test(name)) return allow;
      const ch = str(input.channel_id ?? input.channel);
      const dm = /^[DU]/.test(ch);
      if (/send_message|schedule_message/.test(name)) return gate(dm ? 'slack.dm' : 'slack.post', ch + (input.thread_ts ? `/${str(input.thread_ts)}` : ''), L(`${dm ? '私信' : '在频道发消息'} ${ch}`, `${dm ? 'DM to' : 'Post in channel'} ${ch}`), str(input.message ?? input.text));
      if (/reaction/.test(name)) return gate('slack.react', ch, L(`添加表情 ${str(input.reaction ?? input.name)}`, `Add reaction ${str(input.reaction ?? input.name)}`), str(input));
      if (/canvas/.test(name)) return gate('slack.canvas', ch || null, 'Slack canvas', str(input));
      return gate('mcp.write', null, `Slack ${name}`, str(input));
    }
    // Gmail (the claude.ai connector, or a Gmail server added by hand): LazyWhale only reads mail. Sending, replying,
    // forwarding, drafts, labels, trash and spam marks are held; a Gmail tool not known here is held too.
    if (/gmail/i.test(server)) {
      if (/^(search|get|list|read|download|fetch)/.test(name)) return allow;
      const list = (v: unknown) => (Array.isArray(v) ? v.map(str) : v ? [str(v)] : []).filter(Boolean);
      const to = [...list(input.to), ...list(input.cc), ...list(input.bcc)];
      const ref = str(input.messageId ?? input.replyToMessageId ?? input.replyThreadId ?? input.threadId ?? input.draftId ?? input.id) || null;
      const text = mailText(input, to);
      if (/^(send|reply|forward)/.test(name)) {
        const what = name.startsWith('reply') ? L('回复邮件', 'Reply to email') : name.startsWith('forward') ? L('转发邮件', 'Forward email') : L('发送邮件', 'Send email');
        return gate('mail.send', to.join(', ') || ref, `${what}${to.length ? ` → ${clip(to.join(', '), 80)}` : ref ? ` ${ref}` : ''}`, text || str(input));
      }
      if (/draft/.test(name)) return gate('mail.draft', ref ?? (to.join(', ') || null), L(`邮件草稿（${name}）${to.length ? ` → ${clip(to.join(', '), 80)}` : ''}`, `Email draft (${name})${to.length ? ` → ${clip(to.join(', '), 80)}` : ''}`), text || str(input));
      return gate('mail.modify', ref, L(`修改邮件（${name}）${ref ? ` ${ref}` : ''}`, `Change mail (${name})${ref ? ` ${ref}` : ''}`), str(input));
    }
    if (/atlassian/i.test(server)) {
      if (/^(get|search|lookup|fetch|atlassianUserInfo)/.test(name)) return allow;
      const key = str(input.issueIdOrKey ?? input.issueKey ?? input.pageId ?? input.key) || null;
      if (name === 'addCommentToJiraIssue') return gate('jira.comment', key, L(`Jira 评论 ${key}`, `Jira comment on ${key}`), str(input.commentBody ?? input.body));
      if (name === 'transitionJiraIssue') return gate('jira.transition', key, L(`Jira 状态变更 ${key}`, `Jira transition of ${key}`), str(input.transition ?? input));
      if (name === 'editJiraIssue') return gate('jira.edit', key, L(`修改 Jira ${key}`, `Edit Jira ${key}`), str(input.fields ?? input));
      if (name === 'createJiraIssue') return gate('jira.create', str(input.projectKey) || null, L(`创建 Jira：${clip(str(input.summary), 80)}`, `Create Jira: ${clip(str(input.summary), 80)}`), `${str(input.summary)}\n\n${str(input.description)}`);
      if (name === 'createIssueLink') return gate('jira.link', key, L(`Jira 关联 ${str(input.inwardIssue)} ↔ ${str(input.outwardIssue)}`, `Jira link ${str(input.inwardIssue)} ↔ ${str(input.outwardIssue)}`), str(input));
      if (name === 'addWorklogToJiraIssue') return gate('jira.worklog', key, L(`Jira 登记工时 ${key}`, `Jira worklog on ${key}`), str(input));
      if (/Confluence/.test(name)) return gate('confluence.write', key, `Confluence ${name.replace(/^(create|update)Confluence/, '')} ${key ?? ''}`, str(input.body ?? input.commentBody ?? input));
      if (/^(create|update|add|edit|delete|transition)/.test(name)) return gate('mcp.write', key, `Atlassian ${name}`, str(input));
      return allow;
    }
    if (/google_drive/i.test(server) && /create|update|share|trash|copy/.test(name)) return gate('gdrive.write', str(input.fileId ?? input.name) || null, `Google Drive ${name}`, str(input));
    return allow;
  }

  // The Monitor tool runs a shell command too.
  if (tool !== 'Bash' && tool !== 'Monitor') return allow;
  const cmd = str(input.command);
  if (/\bgh\s+pr\s+merge\b/.test(cmd)) return refuse('gh.pr.merge', L('LazyWhale 硬性规则：任何情况下都不合并 PR。', 'LazyWhale hard rule: never merge a PR.'));
  if (/\bkubectl\b/.test(cmd)) return refuse('kubectl', L('LazyWhale 硬性规则：不操作 k8s。', 'LazyWhale hard rule: do not touch k8s.'));
  if (/\brm\s+-[a-z]*r[a-z]*f?\s+(\/|~\/?)(\s|$)/.test(cmd)) return refuse('rm.root', L('LazyWhale 硬性规则：不删除根目录或个人目录。', 'LazyWhale hard rule: do not delete the root or home directory.'));
  // An outward gh write must name one PR and its text literally: a loop or a $variable hides from the user which PR
  // gets what (A-219 approved 8 PRs from a for-loop with --body-file $f, so the card showed only the command).
  if (/\bgh\s+(pr\s+(review|comment|edit|create)|issue\s+(comment|create|edit)|api\b[^\n]*-X\s*(POST|PATCH|PUT))/.test(cmd)
    && (/\b(for|while|until)\b[^\n]*\bdo\b|\bxargs\b/.test(cmd) || /\bgh\s+(pr|issue)\s+\w+\s+["']?\$/.test(cmd) || /--body-file[ =]["']?[^\s"']*\$/.test(cmd)))
    return refuse('gh.batch', L(`LazyWhale 规则：GitHub 写入操作一次只处理一个 PR，PR 号和正文文件都要写成字面值（不用循环、不用 $变量），每个操作先调用 propose_action 附上完整正文，这样 ${ME} 在卡片上能看到每个 PR 将要发送的内容。请拆成单独的调用重新发送。`, `LazyWhale rule: a GitHub write goes to one PR at a time, with the PR number and the body file written literally (no loops, no $variables), and a propose_action with the full body before each one, so ${ME} can see on the card what goes to each PR. Split it into one call per PR and send again.`));
  const prRef = (re: RegExp) => re.exec(cmd)?.[1] ?? null;
  let m: RegExpExecArray | null;
  if ((m = /\bgh\s+pr\s+review\b([^\n;&|]*)/.exec(cmd))) {
    const approve = /--approve|-a\b/.test(m[1]!);
    return gate(approve ? 'gh.pr.approve' : 'gh.pr.review', prRef(/gh\s+pr\s+review\s+(\S+)/), approve ? `approve PR ${prRef(/gh\s+pr\s+review\s+(\S+)/) ?? ''}` : `PR review ${prRef(/gh\s+pr\s+review\s+(\S+)/) ?? ''}`, cmd);
  }
  if (/\bgh\s+pr\s+comment\b/.test(cmd)) return gate('gh.pr.comment', prRef(/gh\s+pr\s+comment\s+(\S+)/), L(`PR 评论 ${prRef(/gh\s+pr\s+comment\s+(\S+)/) ?? ''}`, `PR comment ${prRef(/gh\s+pr\s+comment\s+(\S+)/) ?? ''}`), cmd);
  if (/\bgh\s+pr\s+create\b/.test(cmd)) { const p = newPr(cmd); return gate('gh.pr.create', p.target, p.summary, cmd); }
  if ((m = /\bgh\s+pr\s+(edit|ready|reopen|close)\b/.exec(cmd))) return gate(m[1] === 'close' ? 'gh.pr.comment' : 'gh.pr.edit', prRef(/gh\s+pr\s+\w+\s+(\S+)/), `PR ${m[1]} ${prRef(/gh\s+pr\s+\w+\s+(\S+)/) ?? ''}`, cmd);
  if (/\bgh\s+issue\s+(create|comment|edit|close)\b/.test(cmd)) return gate('gh.issue', null, L('GitHub issue 写入操作', 'GitHub issue write'), cmd);
  // A review sent through the API is the same act as `gh pr review` (adapters/github.ts ghApiReview).
  if (/\bgh\s+api\b/.test(cmd) && ghApiReview(cmd) && /(-X|--method)\s*POST/i.test(cmd)) { const r = ghApiReview(cmd)!; return gate(r.approve ? 'gh.pr.approve' : 'gh.pr.review', r.pr, r.approve ? `approve PR ${r.pr}` : `PR review ${r.pr}`, cmd); }
  if (/\bgh\s+api\b/.test(cmd) && (/(-X|--method)\s*(POST|PATCH|PUT|DELETE)/i.test(cmd) || /\s-(f|F)\s/.test(cmd) || /mutation/.test(cmd))) return gate('gh.api.write', ghApiPath(cmd) ?? null, L(`GitHub API 写入操作 ${ghApiPath(cmd) ?? ''}`, `GitHub API write ${ghApiPath(cmd) ?? ''}`), cmd);
  // `git -C <dir> push` and `git -c k=v push` are pushes too: they went out unheld before (M-14, M-15, M-54).
  if ((m = /\bgit\s+(?:(?:-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|--[\w-]+=\S+|--no-pager)\s+)*push\b([^\n;&|]*)/.exec(cmd))) {
    const force = /(--force|-f\b|--force-with-lease|\s\+\S)/.test(m[1]!);
    const ref = m[1]!.trim().split(/\s+/).filter((x) => !x.startsWith('-')).slice(-1)[0] ?? null;
    return gate(force ? 'git.push.force' : 'git.push', ref, `${force ? 'force push' : 'push'} ${ref ?? ''}`, cmd);
  }
  if (/\btwg\b/.test(cmd) && /-X\s*(POST|PUT|PATCH|DELETE)/i.test(cmd)) return gate('jira.api', /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(cmd)?.[1] ?? null, L('Jira API 写入操作（twg）', 'Jira API write (twg)'), cmd);
  if (/\bcurl\b/.test(cmd) && /(-X\s*(POST|PUT|PATCH|DELETE)|--data|\s-d\s)/i.test(cmd)) {
    const host = /https?:\/\/([^/\s'"]+)/.exec(cmd)?.[1] ?? '';
    // A Loki read (query, query_range, labels, series) is not a write, even with -G --data-urlencode; the user asked
    // for these to run without a card (M-40, A-203). Every URL must be a loki host, and pushing or deleting log lines
    // stays held.
    const hosts = [...cmd.matchAll(/https?:\/\/([^/\s'"]+)/g)].map((x) => x[1]!);
    if (hosts.length && hosts.every((h) => /^loki[\w-]*\./i.test(h))
      && !/\/(loki\/api\/v1|api\/prom)\/(push|delete)\b|\/compactor\/|-X\s*(PUT|PATCH|DELETE)\b/i.test(cmd)) return allow;
    if (isDeployHost(host)) return gate(isRetry(cmd) ? 'dapp.retry' : 'dapp.land', host, deployWords(host), cmd);
    if (/atlassian|slack|github|google/i.test(host)) return gate('api.write', host, L(`API 写入操作 ${host}`, `API write ${host}`), cmd);
  }
  return allow;
}

