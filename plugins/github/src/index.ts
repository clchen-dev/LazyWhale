import { execFile } from 'node:child_process';
import { definePlugin, type Handled, type LookResult, type Message, type OpenReview, type PluginContext } from '@lazywhale/plugin-sdk';

/*
 * GitHub through the gh CLI (the user's login). Review requests come from a search of open PRs that request him by
 * name (not via a team: those are 100+ and mostly CODEOWNERS noise); a request is new when its PR wasn't in the last
 * result. Mentions, assignments and activity on his own PRs come from his notifications (read-only; nothing is
 * marked read on GitHub).
 */

const TICKET = /\b([A-Z][A-Z0-9]+-\d+)\b/;

interface SearchPr { number: number; title: string; url: string; updatedAt: string; createdAt: string; author: { login: string }; repository: { nameWithOwner: string }; isDraft?: boolean }
/** Where the last look ended. `seen`: the PRs that asked for a review; `seenAt`: when that list was stored, part of a request's id, so a look done again gives the same ids. */
interface State { seen?: string[]; seenAt?: string; notesFrom?: string }

/** The PR's ticket ("[OPS-24418] …") groups port PRs of one fix into one review task. */
const reviewKey = (pr: SearchPr) => {
  const t = TICKET.exec(pr.title)?.[1];
  return t ? `review:${t}` : `gh:${pr.repository.nameWithOwner}#${pr.number}`;
};

/** Runs gh and gives what it printed. A test gives its own. */
export type Gh = (args: string[], signal?: AbortSignal) => Promise<string>;
const realGh: Gh = (args, signal) => new Promise((ok, no) => {
  execFile('gh', args, { timeout: 60_000, signal, maxBuffer: 32 * 1024 * 1024 }, (e, out, err) => {
    if (!e) return ok(out);
    no(signal?.aborted ? e : new Error(`gh ${args.slice(0, 2).join(' ')}: ${(err || out || e.message).trim().slice(0, 300)}`));
  });
});

const PER_PAGE = 50;
/** Pages read at most per look; more is logged. */
export const MAX_PAGES = 10;

/**
 * Every page of a GitHub list, page 1 first, until a page comes back short. After LazyWhale was off for a while more than
 * one page of notifications can be waiting, and the cursor moves past all of them once the look is stored.
 */
export async function allPages<T>(get: (page: number) => Promise<T[]>, perPage = PER_PAGE, maxPages = MAX_PAGES, warn: (m: string) => void = console.warn): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; ; page++) {
    const got = await get(page);
    out.push(...got);
    if (got.length < perPage) break;
    if (page >= maxPages) { warn(`GitHub: more than ${maxPages * perPage} notifications; the oldest were not read`); break; }
  }
  return out;
}

export async function look(l: PluginContext['l'], state: State | null, signal?: AbortSignal, run: Gh = realGh, warn?: (m: string) => void): Promise<LookResult> {
  const gh = async <T>(args: string[]) => JSON.parse(await run(args, signal)) as T;
  const out: Message[] = [];
  const handled: Handled[] = [];
  const prev = state?.seen;
  const seenAt = state?.seenAt ?? 'first';
  const prs = await gh<SearchPr[]>(['search', 'prs', 'user-review-requested:@me', '--state=open', '--limit', '200',
    '--json', 'number,title,url,updatedAt,createdAt,author,repository,isDraft']);
  const now = new Set(prs.map((p) => p.url));
  for (const p of prs) {
    if (prev?.includes(p.url)) continue;
    out.push({
      id: `gh:review:${p.repository.nameWithOwner}#${p.number}:${seenAt}`, kind: 'review_request',
      title: l(`${p.author.login} 请你评审 ${p.repository.nameWithOwner.split('/')[1]}#${p.number}：${p.title}`, `${p.author.login} asked you to review ${p.repository.nameWithOwner.split('/')[1]}#${p.number}: ${p.title}`),
      text: p.isDraft ? '（draft）' : '', url: p.url, author: p.author.login, at: p.updatedAt, sourceKey: reviewKey(p),
    });
  }
  for (const u of prev ?? []) if (!now.has(u)) handled.push({ kind: 'review-gone', url: u });
  const reviewOpen = prs.map((p): OpenReview => ({ key: reviewKey(p), repo: p.repository.nameWithOwner.split('/')[1], number: p.number, title: p.title, url: p.url, author: p.author.login, draft: !!p.isDraft, createdAt: p.createdAt }));

  // Notifications since the last poll that are about the user himself.
  const cursor = state?.notesFrom ?? new Date(Date.now() - 864e5).toISOString();
  const started = new Date().toISOString();
  interface Note { id: string; reason: string; updated_at: string; subject: { title: string; url: string | null; latest_comment_url: string | null; type: string }; repository: { full_name: string } }
  const notes = await allPages<Note>((page) => gh<Note[]>(['api', `/notifications?participating=true&all=true&since=${encodeURIComponent(cursor)}&per_page=${PER_PAGE}&page=${page}`]), PER_PAGE, MAX_PAGES, warn);
  for (const n of notes) {
    if (!['mention', 'assign', 'author'].includes(n.reason)) continue;
    const num = /\/(?:pulls|issues)\/(\d+)$/.exec(n.subject.url ?? '')?.[1];
    const isPr = n.subject.type === 'PullRequest';
    const url = num ? `https://github.com/${n.repository.full_name}/${isPr ? 'pull' : 'issues'}/${num}` : `https://github.com/${n.repository.full_name}`;
    let text = '';
    let author: string | null = null;
    let link = url;
    if (n.subject.latest_comment_url && n.subject.latest_comment_url !== n.subject.url) {
      const c = await gh<{ body?: string; user?: { login: string }; html_url?: string }>(['api', n.subject.latest_comment_url]).catch(() => null);
      text = (c?.body ?? '').slice(0, 1500);
      author = c?.user?.login ?? null;
      link = c?.html_url ?? url;
    }
    const what = n.reason === 'mention' ? l('@了你', 'mentioned you') : n.reason === 'assign' ? l('指派给你', 'assigned you') : l('你的 PR 有新动态', 'has new activity on your PR');
    const ticket = TICKET.exec(n.subject.title)?.[1];
    out.push({
      id: `gh:${n.reason}:${n.id}:${n.updated_at}`, kind: n.reason === 'mention' ? 'mention' : n.reason === 'assign' ? 'assigned' : 'pr_activity',
      title: l(`${author ?? 'GitHub'} ${what}：${n.repository.full_name.split('/')[1]}${num ? `#${num}` : ''} ${n.subject.title}`, `${author ?? 'GitHub'} ${what}: ${n.repository.full_name.split('/')[1]}${num ? `#${num}` : ''} ${n.subject.title}`),
      text, url: link, author, at: n.updated_at, sourceKey: ticket ? `review:${ticket}` : num ? `gh:${n.repository.full_name}#${num}` : null,
    });
  }
  return { messages: out, baseline: !prev, handled, openReviews: reviewOpen, state: { seen: [...now], seenAt: started, notesFrom: started } };
}

export default definePlugin({
  activate(ctx) {
    ctx.connectors.provide('github', {
      test: async (signal) => ({ account: (await realGh(['api', 'user', '--jq', '.login'], signal)).trim() }),
      look: (from, signal) => look(ctx.l, from as State | null, signal, realGh, ctx.log.warn),
    });
  },
});
