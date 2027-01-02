import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { tr } from '../i18n.ts';
import { ME } from '../config.ts';
import type { ActionAdapter, Verdict } from '../core/classify.ts';
import { simpleCommands } from '../core/shellParts.ts';
import { executed } from '../core/executed.ts';
import { ghApi, ghCalls, reviewVerdict } from '../core/ghWords.ts';

/**
 * The text a gh command sends: its --body-file / -F file (relative to the session's folder), a heredoc fed to --body,
 * or a quoted --body / -b. Null when it sends none.
 */
export function ghBody(cmd: string, cwd?: string): string | null {
  // A bare path ends at white space or a shell operator; `)` and a backtick end it too (`$(gh … --body-file f)`).
  const file = /(?:--body-file|\s-F)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)`]+))/.exec(cmd);
  if (file) {
    const f = file[1] ?? file[2] ?? file[3]!;
    // `cd <dir>; gh … --body-file rel/path`: the path is relative to that dir.
    const before = cmd.slice(0, file.index);
    const cds = [...before.matchAll(/(?:^|[;&|]\s*)cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g)];
    const lastCd = cds.at(-1);
    if (lastCd) { const d = lastCd[1] ?? lastCd[2] ?? lastCd[3]!; cwd = isAbsolute(d) || !cwd ? d : join(cwd, d); }
    const path = isAbsolute(f) || !cwd ? f : join(cwd, f);
    try { if (existsSync(path)) return readFileSync(path, 'utf8').slice(0, 20000); } catch { /* unreadable: fall back to the command */ }
    return null;
  }
  const doc = /<<-?\s*['"]?(\w+)['"]?\n([\s\S]*?)\n\s*\1\b/.exec(cmd);
  if (doc && /--body|\s-b\s/.test(cmd)) return doc[2]!;
  const inline = /(?:--body|\s-b)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(cmd);
  return inline ? (inline[1] ?? inline[2] ?? '').replace(/\\"/g, '"').replace(/\\n/g, '\n') : null;
}

/**
 * A `gh pr create`: its card's target and summary. The repository is part of the target ("owner/repo:base", as for a
 * push), so PRs from two repositories onto one line are two cards. With the base alone they were one card: the e2e-tests
 * PR replaced the fix PR of the same line as "the content changed", the fix PR card left the queue unseen, and the
 * session waited for it (M-247, 12-09). Without -R the target is the base alone, as before.
 */
export function newPr(cmd: string): { target: string | null; summary: string } {
  const base = /(?:--base|-B)[ =]["']?([^\s"']+)/.exec(cmd)?.[1] ?? null;
  const repo = /(?:^|\s)(?:-R|--repo)[ =]["']?([\w.-]+\/[\w.-]+)/.exec(cmd)?.[1] ?? null;
  const name = repo ? `${repo.split('/').pop()} ` : '';
  return { target: base && repo ? `${repo}:${base}` : base, summary: tr('github.openPrOther', { name, base, hasBase: base != null }) };
}

/**
 * A `gh api` call that changes something: another method than GET, or fields, which make it a POST unless it says GET.
 * Each command of the line is read by itself: the -f of a later `rm -f` is not a field. A GraphQL call is told by its
 * query; one that is not written out is held by the second look (core/gateHarden.ts).
 */
export const ghApiWrites = (cmd: string): boolean => simpleCommands(cmd).some((p) => {
  if (!/\bgh\s+api\b/.test(p)) return false;
  const method = /\s(?:-X|--method)[\s=]*["']?([A-Za-z]+)/.exec(p)?.[1]?.toUpperCase();
  if (method) return method !== 'GET' && method !== 'HEAD';
  return /\bgraphql\b/.test(p) ? /mutation/.test(p) : /\s(?:-[fF]|--(?:raw-)?field\b|--input\b)/.test(p);
});

/** Whether a `gh pr review` approves: by its own options; by the words after it when the command cannot be read that way. */
export const reviewApproves = (cmd: string, after: string): boolean => { const v = reviewVerdict(cmd); return v ? v === 'approve' : /--approve|-a\b/.test(after); };

/** `gh api` options that take a value, so the word after one is not the endpoint. */
const API_VALUE_OPTS = /^(-X|--method|-f|--raw-field|-F|--field|-H|--header|-q|--jq|-t|--template|--input|--hostname|--cache|-p|--preview)$/;
/**
 * The endpoint of a `gh api` call: its first word that is neither an option nor an option's value. It is what tells
 * one API write from another, so it is the card's target. (It used to be the word right after `gh api`: with the
 * method first, `gh api -X POST repos/o/r/pulls/3565/reviews …`, every call's target was "-X", and three approvals
 * of three PRs replaced one another as "the same card with new content": two cards were lost, M-367 on 11-20.)
 */
export function ghApiPath(cmd: string): string | null {
  const m = /\bgh\s+api\b([^\n;&|]*)/.exec(cmd);
  if (!m) return null;
  const words = m[1]!.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (API_VALUE_OPTS.test(w)) { i++; continue; }
    if (w.startsWith('-')) continue;
    return w.replace(/^["']|["']$/g, '');
  }
  return null;
}
/**
 * A PR review submitted through the API (POST …/pulls/<n>/reviews with an event): which PR, and whether it approves.
 * Without an event the call only saves a draft review nobody sees yet: that stays a plain API write.
 */
export function ghApiReview(cmd: string): { pr: string; approve: boolean } | null {
  const n = /(?:^|\/)pulls\/(\d+)\/reviews$/.exec(ghApiPath(cmd) ?? '')?.[1];
  // The event from the call's own fields: the review's text may hold "event=APPROVE" too.
  const api = ghCalls(cmd).map(ghApi).find((a) => a && /\/pulls\/\d+\/reviews$/.test(a.path));
  const event = /event=["']?(APPROVE|COMMENT|REQUEST_CHANGES)\b/i.exec(api ? api.fields.filter((f) => /^event=/i.test(f)).at(-1) ?? '' : cmd)?.[1];
  return n && event ? { pr: n, approve: event.toUpperCase() === 'APPROVE' } : null;
}

/**
 * A PR review is posted with `gh pr review` only (the user's rule, 12-01). The API form does the same act in a second
 * spelling: 37 reviews in a month, from 3 tasks, went out as `gh api -X POST …/pulls/<n>/reviews -f event=…`, which
 * the workspace's review skill does not use, the action catalog does not recognize, and a card shows less clearly.
 * One act, one form: why such a call is refused, or null. A draft review (no event) is not a review yet and is left
 * to the gate's ordinary handling.
 */
export function reviewFormReason(shell: string): string | null {
  const parts = executed(shell).split(/\n|&&|\|\||;/);
  const hit = parts.map((p) => ({ p, r: ghApiReview(p) })).find((x) => x.r);
  if (!hit?.r) return null;
  const repo = /repos\/([\w.-]+\/[\w.-]+)\/pulls\//.exec(ghApiPath(hit.p) ?? '')?.[1] ?? '<owner>/<repo>';
  const verdict = reviewVerdict(hit.p);
  const flag = hit.r.approve ? '--approve' : verdict === 'request_changes' ? '--request-changes' : '--comment';
  return `LazyWhale rule: a PR review is posted with \`gh pr review\` only, not through \`gh api …/reviews\`. Run instead: gh pr review ${hit.r.pr} -R ${repo} ${flag} --body-file <file with the review text>. It applies to the PR's current head: read the head first and do not post if it is not the commit you reviewed.`;
}

/**
 * GitHub through the gh CLI: reviews, approvals, comments, new and edited PRs, issues and API writes are held; a merge
 * is refused. What a card shows for a gh command is the text it sends (ghBody), with the command beside it.
 */
export const github: ActionAdapter = {
  id: 'github',
  classify(c) {
    if (c.kind !== 'shell' || !/(^|[^\w-])gh\s/m.test(c.command)) return null;
    const cmd = c.command;
    const held = (cls: Verdict['cls'], target: string | null, summary: string): Verdict => {
      const body = ghBody(cmd, c.cwd);
      return { cls, target, summary, payload: body ?? cmd, ...(body !== null ? { command: cmd } : {}) };
    };
    if (/\bgh\s+pr\s+merge\b/.test(cmd)) return { cls: 'code.merge', target: null, summary: '', payload: '' };
    // An outward gh write must name one PR and its text literally: a loop or a $variable hides from the user which PR
    // gets what (A-219 approved 8 PRs from a for-loop with --body-file $f, so the card showed only the command).
    if (/\bgh\s+(pr\s+(review|comment|edit|create)|issue\s+(comment|create|edit)|api\b[^\n]*-X\s*(POST|PATCH|PUT))/.test(cmd)
      && (/\b(for|while|until)\b[^\n]*\bdo\b|\bxargs\b/.test(cmd) || /\bgh\s+(pr|issue)\s+\w+\s+["']?\$/.test(cmd) || /--body-file[ =]["']?[^\s"']*\$/.test(cmd))) {
      return { cls: 'code.batch', target: null, summary: '', payload: '', reason: tr('common.lazywhaleRuleAGithub', { yourName: ME }) };
    }
    const prRef = (re: RegExp) => re.exec(cmd)?.[1] ?? null;
    let m: RegExpExecArray | null;
    if ((m = /\bgh\s+pr\s+review\b([^\n;&|]*)/.exec(cmd))) {
      const approve = reviewApproves(cmd, m[1]!);
      const pr = prRef(/gh\s+pr\s+review\s+(\S+)/);
      return held(approve ? 'code.approve' : 'code.review', pr, approve ? `approve PR ${pr ?? ''}` : `PR review ${pr ?? ''}`);
    }
    if (/\bgh\s+pr\s+comment\b/.test(cmd)) { const pr = prRef(/gh\s+pr\s+comment\s+(\S+)/); return held('code.comment', pr, tr('github.prCommentOther', { pr, hasPr: pr != null })); }
    if (/\bgh\s+pr\s+create\b/.test(cmd)) { const p = newPr(cmd); return held('code.open', p.target, p.summary); }
    // Closing a PR is held like a comment: one click, never on its own.
    if ((m = /\bgh\s+pr\s+(edit|ready|reopen|close)\b/.exec(cmd))) { const pr = prRef(/gh\s+pr\s+\w+\s+(\S+)/); return held(m[1] === 'close' ? 'code.comment' : 'code.edit', pr, `PR ${m[1]} ${pr ?? ''}`); }
    if (/\bgh\s+issue\s+(create|comment|edit|close)\b/.test(cmd)) return held('code.issue', null, tr('common.githubIssueWrite'));
    if (ghApiWrites(cmd)) {
      // A review sent through the API is the same act as `gh pr review`: the same class, and the PR as its target.
      const review = ghApiReview(cmd);
      if (review) return held(review.approve ? 'code.approve' : 'code.review', review.pr, review.approve ? `approve PR ${review.pr}` : `PR review ${review.pr}`);
      const path = ghApiPath(cmd);
      return held('code.api', path, tr('github.githubApiWriteOther', { path, hasPath: path != null }));
    }
    return null;
  },
  fixtures: [
    { tool: 'Bash', input: { command: 'gh pr review 3018 --repo o/r --approve --body "LGTM"' }, expect: 'code.approve' },
    { tool: 'Bash', input: { command: 'gh api -X POST repos/o/r/pulls/3565/reviews -f event=APPROVE -f commit_id=abc' }, expect: 'code.approve' },
    { tool: 'Bash', input: { command: 'gh api repos/o/r/pulls/3565/reviews --method POST -f event=COMMENT -f body=x' }, expect: 'code.review' },
    { tool: 'Bash', input: { command: 'gh api -X PATCH repos/o/r/issues/7 -f state=closed' }, expect: 'code.api' },
    { tool: 'Bash', input: { command: 'gh pr review 3018 --repo o/r --comment --body "two notes"' }, expect: 'code.review' },
    { tool: 'Bash', input: { command: 'gh pr comment 3018 --body "hi"' }, expect: 'code.comment' },
    { tool: 'Bash', input: { command: 'gh pr create --base REL.202602AM3.External --title x --body y' }, expect: 'code.open' },
    { tool: 'Bash', input: { command: 'gh pr create -R o/r --head REL.202602AM3.External.KEY-1 --base REL.202602AM3.External --title x --body y' }, expect: 'code.open' },
    { tool: 'Bash', input: { command: 'gh pr edit 3018 --add-reviewer someone' }, expect: 'code.edit' },
    { tool: 'Bash', input: { command: 'gh pr close 3018' }, expect: 'code.comment' },
    { tool: 'Bash', input: { command: 'gh issue comment 12 --body x' }, expect: 'code.issue' },
    { tool: 'Bash', input: { command: 'gh api repos/o/r/pulls/1/reviews -X POST -f body=x' }, expect: 'code.api' },
    { tool: 'Bash', input: { command: ['gh pr', 'merge 3018 --squash'].join(' ') }, expect: 'code.merge' },
    { tool: 'Bash', input: { command: 'for p in 1 2; do gh pr comment $p --body x; done' }, expect: 'code.batch' },
    { tool: 'Bash', input: { command: 'gh pr view 3018 --json state' }, expect: 'allow' },
    { tool: 'Bash', input: { command: 'gh api repos/o/r/pulls/1' }, expect: 'allow' },
    { tool: 'Bash', input: { command: 'gh api -X GET search/issues -f q=x; rm -f out.txt' }, expect: 'allow' },
  ],
};
