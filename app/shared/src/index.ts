import type { Text } from '@lazywhale/language';
export type { Text } from '@lazywhale/language';
// Types shared by the LazyWhale server and its page. The server is the only writer; the page receives these over /api
// and the /ws event stream.

import type { PetWhere } from '@lazywhale/pets-contract';
import type { VoiceChoice } from '@lazywhale/voice-contract';

export * from '@lazywhale/cron-contract';
export * from './cronWords.ts';
export * from './branches.ts';
export * from '@lazywhale/pets-contract';
export * from '@lazywhale/voice-contract';
export * from './login.ts';
export * from './waiting.ts';
export * from './taskNo.ts';
export * from './shortcuts.ts';
import type { Shortcuts } from './shortcuts.ts';

/** Where a task is in its life. */
export type TaskState =
  | 'proposed' // came from a signal; waits for you to click Go
  | 'ready' // queued for a free session slot
  | 'running' // a session is working on it
  | 'waiting' // something waits on you (a question, an action to approve)
  | 'sleeping' // its sessions went to sleep after being idle; any work wakes them
  | 'done' // goal met; teardown follows after a short grace period
  | 'dropped' // you called it off; teardown follows
  | 'blocked' // teardown found work that isn't pushed: it waits for your decision
  | 'archived'; // everything released; only the card, summary and action log remain

export const LIVE_STATES: TaskState[] = ['ready', 'running', 'waiting', 'sleeping'];
export const CLOSED_STATES: TaskState[] = ['done', 'dropped', 'archived'];

export type Priority = 'now' | 'today' | 'week';

export interface TemplateInfo {
  id: string;
  label: string;
  /** One line: what this kind of task does. */
  description: string;
}

/** A Jira ticket a task is about, read live. statusCategory: Jira's new / indeterminate / done. */
export interface TicketInfo { key: string; title: string; url: string; status: string; statusCategory: string | null; priority: string | null; assignee: string | null; type: string | null }
/** A PR a task is about, read live. myReview: the user's latest review state on it, if any. */
export interface PrInfo { repo: string; n: string; title: string; url: string; base: string; author: string; state: 'OPEN' | 'DRAFT' | 'MERGED' | 'CLOSED'; reviewDecision: string | null; myReview: string | null; additions: number; deletions: number }
export interface TaskLinks {
  at: string; tickets: TicketInfo[]; prs: PrInfo[];
  /** Tickets and PRs the task names that are not in the lists because they could not be read (or are too many), so nothing is known of them. */
  unread?: string[];
}

/** A task found by the board's search box. `where`: which part of the task matched; `snippet`: the text around it. */
export interface SearchHit { id: string; title: string; state: TaskState; updatedAt: string; where: string; snippet: string }

export interface TaskSummary {
  /** Short and readable, e.g. "M-12". */
  id: string;
  title: string;
  goal: string;
  template: string;
  /** De-duplication key of what started it: "gh:web-platform#2806", "jira:INC-2021", "slack:C1/1730…", or null. */
  sourceKey: string | null;
  sourceUrl: string | null;
  state: TaskState;
  priority: Priority;
  project: string | null;
  /** Where its work happens (a git worktree of the workspace repo). */
  workdir: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  /** When a done/dropped task's resources are released (grace period), if pending. */
  teardownAt: string | null;
  /** How many things on it wait for you right now. */
  needsYou: number;
  /** Results from this task to read (its replies, its conclusion), and blocking cards you put aside (稍后). */
  toRead: number;
  later: number;
  sessionIds: string[];
  /** What runs its sessions: 'claude', or an executor of a plugin (GET /api/executors names them). */
  executor: string;
  /** Final summary written when the task ends. */
  summary: string | null;
  /** The latest next step a session reported. */
  next: { owner: 'claude' | 'you' | 'none'; text: string } | null;
  /** The latest milestone, one line, for the board. */
  lastNote: string | null;
  /** A resident task (kept awake from the page): it never ends on its own. */
  resident: boolean;
  /** A resident task with no live Claude session: its session's last sign of life. Null while it runs. */
  down: string | null;
  /** Pinned by you: stays on the board and keeps its worktree and session after it is done, until unpinned. */
  pinned: boolean;
  /** What it is about, as short labels for the board: ticket keys, "repo#123", "Slack". At most three. */
  refs: string[];
  /** Kinds of work, e.g. "review". A tag can carry a limit on how many of its tasks run at once. */
  tags: string[];
  /** A ready task held back by a tag limit: which tag is full, and its limit. */
  queuedBy: { tag: string; limit: number } | null;
  /** Follow-up: `on` until the task is reported done with nothing left, closed or dropped. */
  follow: TaskFollow;
  /** What drove the task's latest session run; null before its first start. */
  harness: HarnessVersion | null;
  /**
   * Opened by hand with the board's "+" and given no instruction yet: no goal, a placeholder title, an idle session
   * waiting for the user's first message (which becomes the goal).
   */
  blank: boolean;
  /** A shell command that wakes the task's session if it sleeps and attaches to it in your own terminal; null once closed. */
  attach: string | null;
  /** Its place among the tasks you lined up next (1 = first); absent when it is not lined up. */
  upNext?: number;
  /** You have the terminal of one of its sessions open on a page you are looking at: it keeps its slot and does not sleep. */
  handsOn?: boolean;
  /** Messages LazyWhale keeps for its sleeping session until a slot is free. */
  queuedMessages?: number;
  /** Other tasks about the same ticket or PR that were kept apart from it (app/server/src/related.ts); absent when none. */
  related?: TaskRelated[];
}

/** A task linked to another one. `why`: what they share, one line. */
export interface TaskRelated { id: string; title: string; state: TaskState; template: string; why: string | null }

/**
 * Harness version of a run. `workspace`: the workspace-repo commit the worktree was cut from. `lazywhale`: LazyWhale's commit
 * ("+" = with changes not committed). `override`: hash of the personal parts (role as rendered, the user's own
 * CLAUDE.md, enabled plugins). `id` is a hash of all five.
 */
export interface HarnessVersion { id: string; workspace: string; lazywhale: string; override: string; model: string; cli: string }

/**
 * `at`: when LazyWhale looks at the task next (null while its session works or a card waits on the user). `waitingOn`: what
 * it waits for. `n`: follow-ups since anything new happened.
 * `keep`: the user's choice (the "Follow up" box), else the default of the task's kind.
 */
export interface TaskFollow {
  on: boolean; at: string | null; waitingOn: string | null; n: number;
  /** When its session's part is done and something is left for other people: true = the task stays and is followed up; false = it ends there. */
  keep: boolean;
}

/**
 * New messages that arrived for a card's task while the card waited. `state`: looking = not judged yet; keep /
 * withdraw / revise = LazyWhale's read of what they mean for this card. `auto`: LazyWhale acted on its read (took the card down,
 * or asked the session for a new version).
 */
export interface CardNews {
  items: { id: string; title: string; text: string; url: string | null; author: string | null; at: string }[];
  state: 'looking' | 'keep' | 'withdraw' | 'revise';
  why: string | null;
  /** Whose message the read rests on. */
  by: string | null;
  at: string;
  auto?: boolean;
  /** The PR head this read was made for (new commits after the card was drafted). */
  head?: string | null;
}

/** What 立即同步 did. */
export interface SyncResult { fresh: number; handled: number; staleCards: number; followed: number; ms: number; errors: string[] }

export type ResourceKind = 'worktree' | 'branch' | 'tmux-window' | 'claude' | 'process' | 'dir' | 'port' | 'transcript';

export interface Resource {
  id: number;
  taskId: string;
  kind: ResourceKind;
  /** Path, pid, tmux target, session id, branch name… what release() needs. */
  handle: string;
  note: string | null;
  state: 'held' | 'released' | 'kept' | 'failed';
  createdAt: string;
  releasedAt: string | null;
  /** For transcripts: when they get deleted. */
  releaseAfter: string | null;
  error: string | null;
}

/** L0 always waits for you; L1 one click; L2 runs after an undo window; L3 runs right away. */
export type Level = 'L0' | 'L1' | 'L2' | 'L3';

/** LazyWhale's plain-Chinese brief of a pending action, so you can decide from the card. */
/** One PR inside a review digest. Repo, branch and title are from GitHub; the verdict is read off the drafted action. */
export interface DigestPr { actionId: string; repo: string; n: string; title: string; base: string; url: string | null; additions: number | null; deletions: number | null; verdict: 'approve' | 'request_changes' | 'comment'; note: string }

/** The summary card of a review task that waits on several PR actions (one ticket, many repos and branches). */
export interface ReviewDigest {
  task: string; at: string; actionIds: string[]; ticket: string | null; ticketUrl?: string;
  problem: string; change: string[]; verdict: string; prs: DigestPr[];
  recommend: 'approve' | 'edit' | 'reject'; reason: string;
}

/**
 * A re-review: the user's last review of the same PR that went out, and what the author pushed since. `commits` are
 * the new ones (newest last, at most 8 kept; `count` is all of them). `head` unchanged means nothing was pushed.
 */
export interface PriorReview {
  actionId: string; task: string | null; verdict: 'approve' | 'request_changes' | 'comment'; at: string;
  sameVerdict: boolean; sameHead: boolean; count: number; commits: { sha: string; title: string; at: string }[];
  compareUrl: string | null;
}

export interface ActionBrief {
  /**
   * LazyWhale's one remark on the card, or empty: only what the session's own text does not say and no mechanism enforces
   * (a promise made in the user's name that someone else has to keep, a statement with nothing behind it).
   */
  hint?: string;
  recommend: 'approve' | 'edit' | 'reject'; reason: string;
  /** Briefs written before 12-08 (LazyWhale's own summary of the action); the card no longer shows a new one. */
  summary?: string; points?: string[]; risk?: string; related?: string;
  /** The notes from memory the brief was written with, and where the action contradicts one. */
  memory?: MemoryRef[]; conflicts?: (MemoryRef & { text: string })[];
}

// ---------- memory (app/server/src/memory.ts) ----------

/** What a note LazyWhale wrote is about; notes sessions wrote keep their Claude Code type (feedback, project, reference, user). */
export type MemoryKind = 'process' | 'people' | 'standard' | 'answer' | 'routing';
export interface MemoryRef { id: number; name: string }
/** One thing the user corrected: `ref` is the action or question it happened on. */
export interface MemoryCorrection { ref: string; kind: 'reject' | 'edit' | 'choice' | 'answer'; task: string | null; taskTitle: string | null; at: string; cls: string | null; context: string; /** Only what the user typed, or the option they picked. */ said: string; /** `said` is an option a session worded. */ picked?: true }
export interface MemoryEvidence { ref: string; kind: string; task: string | null; at: string; quote: string; /** The quote is an option a session worded; the user picked it. */ picked?: true }
export interface MemoryDraft {
  title: string; description: string; kind: MemoryKind; body: string; slug: string; question?: string; answer?: string;
  applies: { classes?: string[]; templates?: string[]; terms?: string[] };
  /** For a candidate that corrects an existing note: what changes, in a sentence. */
  change?: string;
  /** For a candidate that shortens a long note: the hash of the text it was made from (memory.ts splitLong). */
  split?: string;
  /** For a candidate that corrects an existing note: the hash of the text it was made from, to see whether the note changed since. */
  base?: string;
  /** 以后都这样, not written up yet: the user's words alone, for a note nobody will read first (`body` also quotes the card). */
  raw?: string;
}
export interface MemoryNote {
  id: number; file: string | null; name: string; description: string; kind: string;
  /** candidate: waits for the user · watch: an inferred preference seen once · active: a note file. */
  state: 'candidate' | 'watch' | 'active' | 'rejected' | 'expired' | 'archived' | 'merged';
  origin: 'lazywhale' | 'session';
  /** The day the user confirmed it; null = a session wrote it and he has not looked. */
  confirmed: string | null;
  /** Written or changed by a session since he last saw it. */
  unseen: boolean;
  used: number; lastUsed: string | null;
  /** Times he had to say again what this note already says; missedNew = since he last looked at it. */
  missed: number; missedNew: number;
  /** LazyWhale may answer a session's question from this note by itself. */
  direct: boolean;
  /** A candidate that corrects an existing note: that note's file. */
  target: string | null;
  draft: MemoryDraft | null; evidence: MemoryEvidence[]; applies: { classes?: string[]; templates?: string[]; terms?: string[] };
  createdAt: string; updatedAt: string;
  body?: string; oldBody?: string; stale?: boolean;
  /** You had confirmed it, and somebody else changed it since: it no longer counts as confirmed. */
  lapsed?: boolean;
  /** Which text this shows (of a candidate: of the note it changes). Sent back with a confirm or an edit, so a newer text is never replaced unseen. */
  hash?: string | null;
}
/** One thing LazyWhale did to the notes by itself (automatic mode). skipped: not written, the text looked like it held a credential. */
export interface MemoryChange {
  id: number; at: string; kind: 'new' | 'update' | 'split' | 'archive' | 'skipped';
  /** The note, while it is there. */
  note: number | null;
  name: string; summary: string; evidence: MemoryEvidence[]; undoneAt: string | null;
}
export interface MemoryStatus {
  enabled: boolean; running: boolean;
  /** Notes are written without asking (settings.memoryAuto). */
  auto: boolean;
  last: { at: string; by: string; corrections: number; read: number; candidates: number; covered: number; oneoff: number; watch: number; error: string | null } | null;
  candidates: number; unseen: number; review: number;
  /** Corrections no consolidation has read yet. */
  waiting: number;
  at: string;
}
export interface MemoryStats {
  repeats: { week: string; covered: number; read: number }[];
  rejected30: number; asks30: number; suggested30: number; suggestTaken: number; suggestDecided: number;
  accepted: number; refused: number; conflicts: number; conflictsHeeded: number;
}
export interface MemoryView {
  dir: string; status: MemoryStatus; stats: MemoryStats;
  /** Long notes that were there before LazyWhale: left as they are unless the user wants them shortened too. */
  older: { long: number; shorten: boolean };
  candidates: MemoryNote[]; /** Automatic mode: what LazyWhale did, newest first. */ changes: MemoryChange[]; watching: MemoryNote[]; unseen: MemoryNote[]; review: MemoryNote[]; all: MemoryNote[];
  /** With a search: the ids of the notes whose name, description or text contain it. */
  hits: number[] | null;
}
/** LazyWhale's suggested answer to a session's question, from a note. */
export interface AskSuggest { answer: string; option: number | null; id: number; name: string; why: string; direct?: boolean }

/** A decision folded into an action card: one option sends the action as drafted, the others send the session back. */
export interface ActionChoice { question: string; options: { label: string; description?: string; sends: boolean; recommended?: boolean }[] }

/** superseded = the session sent a new version (or changed it after approval); withdrawn = the session took it back. */
export type ActionState = 'pending' | 'approved' | 'rejected' | 'executed' | 'expired' | 'refused' | 'superseded' | 'withdrawn' | 'ignored' | 'redirected' | 'stale';

/**
 * What an action does, as one fixed word: the label a card leads with, the same in a single card and in a row of a
 * summary card. `tone` is how it reads at a glance: ok lets something through, bad stops it, plain only leaves a
 * note, msg reaches a person (a message, an email), ticket changes a ticket or a page, code changes a repo or runs a job.
 * A class has one or more of these (a review either requests changes or only comments); levels stay per class.
 */
export const ACTION_VERBS = {
  approve: { tone: 'ok' },
  request_changes: { tone: 'bad' },
  review_comment: { tone: 'plain' },
  pr_comment: { tone: 'plain' },
  pr_close: { tone: 'bad' },
  pr_reopen: { tone: 'code' },
  pr_ready: { tone: 'code' },
  pr_reviewers: { tone: 'msg' },
  pr_edit: { tone: 'code' },
  pr_open: { tone: 'code' },
  push: { tone: 'code' },
  force_push: { tone: 'bad' },
  issue: { tone: 'code' },
  code_api: { tone: 'code' },
  post: { tone: 'msg' },
  reply_thread: { tone: 'msg' },
  dm: { tone: 'msg' },
  react: { tone: 'plain' },
  canvas: { tone: 'msg' },
  mail_send: { tone: 'msg' },
  mail_reply: { tone: 'msg' },
  mail_forward: { tone: 'msg' },
  mail_draft: { tone: 'plain' },
  mail_modify: { tone: 'plain' },
  ticket_comment: { tone: 'ticket' },
  ticket_transition: { tone: 'ticket' },
  ticket_edit: { tone: 'ticket' },
  ticket_create: { tone: 'ticket' },
  ticket_link: { tone: 'ticket' },
  ticket_worklog: { tone: 'ticket' },
  ticket_api: { tone: 'ticket' },
  doc_write: { tone: 'ticket' },
  doc_comment: { tone: 'ticket' },
  land: { tone: 'code' },
  retry_job: { tone: 'code' },
  page_publish: { tone: 'ticket' },
  files_write: { tone: 'ticket' },
  api_write: { tone: 'code' },
  tool_call: { tone: 'code' },
  unknown_write: { tone: 'bad' },
  config_change: { tone: 'code' },
  stack_force: { tone: 'bad' },
  other: { tone: 'plain' },
} as const satisfies Record<string, { tone: 'ok' | 'bad' | 'plain' | 'msg' | 'ticket' | 'code' }>;
export type ActionVerb = keyof typeof ACTION_VERBS;
/** An action as "verb · object": `object` is what it touches in words a person reads (repo #PR, #channel, a name, a ticket key). */
/**
 * The ticket a card is about, for the line under its header (app/server/src/cardTicket.ts). Only a certain one is given.
 * The facts are null until Jira was read.
 */
export interface CardTicket { key: string; url: string; title: string | null; status: string | null; statusCategory: string | null; assignee: string | null }

export interface ActionWhat { verb: ActionVerb; object: string; url: string | null; extra: string | null }

/** The action catalog in use (app/server/src/catalog.ts) and what it took in the last 30 days. */
export interface CatalogView {
  mode: 'off' | 'shadow'; ref: string; commit: string | null; problem: string | null;
  rejected: { file: string; id: string; why: string }[];
  actions: { id: string; title: string; cls: string; grant: 'none' | 'step' | 'named'; effects: { text: boolean; notifies: boolean; attests: boolean; reversible: boolean }; file: string; n: number; rejected: number }[];
  flows: { id: string; title: string; main: string; steps: string[] }[];
  /** Outward writes of the last 30 days that were labelled, and how many of them are in no catalog entry. */
  writes: number; custom: number;
}

/**
 * The writes of the last 30 days that are in no catalog entry, grouped by shape (app/server/src/catalogShapes.ts).
 * `why`: `unmatched` (no entry recognizes it: a candidate for the catalog), `wrapped` (a catalog action written with
 * a pipe, a redirect or several commands, so it cannot be read with certainty), `no_write` (the gate held a line in
 * which no single command is a write).
 */
export interface CatalogShape {
  key: string; why: 'unmatched' | 'wrapped' | 'no_write'; text: string; would: string | null;
  /** Rows in 30 days and in the last 7; how many of them ran; when the last one was. */
  n: number; n7: number; executed: number; last: string;
  examples: { id: string; task: string | null; at: string; state: string; line: string }[];
  /** You marked it as not for the catalog. */
  ignored: boolean;
  /** The task drafting its catalog entry, when one is open. */
  draftTask: string | null;
}

export interface ActionItem {
  /** A local tool's act on a web site, while it waits: the whole site can be allowed for the task. */
  site?: string;
  /** The catalog action it is (id and title), or `custom` when it is in no entry; absent when not labelled. */
  kind?: { id: string; title: string; custom: boolean };
  /** A push run in the folder of one release line (ports/<line>/<repo>) whose branch belongs to another line. */
  lineMismatch?: { folderLine: string; branch: string };
  /** The action as a fixed verb and its object, for the card's first line (app/server/src/core/actionWhat.ts). */
  what?: ActionWhat | null;
  /** The one ticket this action is about, when that is certain. On a full item only. */
  ticket?: CardTicket | null;
  /** Made in the turn a LazyWhale follow-up woke the session for. */
  followUp?: boolean;
  /** What this task last sent to the same place (thread, ticket, PR), when it did: a reminder reads as a follow-up to it. */
  earlier?: { id: string; at: string | null; text: string; url: string | null } | null;
  /** The target with Slack ids named (#channel, DM with someone), for showing; `target` stays the raw id. */
  targetLabel?: string | null;
  /** e.g. "A-31". */
  id: string;
  taskId: string | null;
  sessionId: string | null;
  /** The tool the session tried to call (mcp__…__slack_send_message, Bash…). */
  tool: string;
  /** The neutral class (app/server/src/core/actions.ts), e.g. "chat.post", "ticket.comment", "code.review", "ci.land". */
  actionClass: string;
  /** The system it goes to (slack, jira, github, git…); null when none is known. */
  adapter?: string | null;
  /** The account it goes out from (its email), when it is not the primary one. */
  account?: string;
  /** Who or what it touches: a Jira key, PR, channel, branch. */
  target: string | null;
  /** One line a person reads in the queue. */
  summary: string;
  /** What will be sent: the message or comment text (for a gh command, the body, read from its --body-file). */
  payload: string;
  /** What the session's proposal said, when it is not what the call sends (the card shows both). */
  declared?: string | null;
  /** The session's own two lines (propose_action): the situation this is about, and what approving does. */
  background?: string | null;
  does?: string | null;
  /** The command the session ran, when the action is a shell command. */
  command: string | null;
  /** Where the target lives (Slack thread or DM, Jira issue, PR), to open it from the card. */
  targetUrl?: string | null;
  /** The task's session is re-checking this card against its source right now. */
  rechecking?: boolean;
  /** The summary card of the review this action is part of, when its task waits on several PR actions. */
  digest?: ReviewDigest | null;
  /** For a PR review action: the user's earlier review of this PR and what changed since (null on a first review). */
  prior?: PriorReview | null;
  /** Another PR action of the same task whose changed lines are exactly these (LazyWhale compared the diffs itself). */
  samePatchAs?: { actionId: string; pr: string; state: ActionState } | null;
  /** The cards this one goes out after, as they are now (app/server/src/order.ts). On a waiting card only. */
  after?: { id: string; state: ActionState; /** Its call went out and came back as a failure. */ failed?: boolean }[];
  /** Those of `after` that still wait for you: while there is one, this card cannot be approved (it can be rejected). */
  blockedBy?: string[];
  /**
   * The questions to you this card rests on (what it sends depends on the answer), as they are now: the ones the
   * session named with `needs_answer`, and any open question of the task that LazyWhale's own read of the card names.
   * While one is open the card says "answer that first" and Approve asks again. On a waiting card only.
   */
  needsAnswer?: { id: string; question: string; open: boolean }[];
  /** One of `after` did not go out as it stood (rejected, withdrawn, edited): what this card says may no longer hold. */
  premiseChanged?: boolean;
  /** On an approved card: those of `after` that have not gone out and worked yet. Its call is held back until they have. */
  waitsFor?: string[];
  /** The action whose decision this one took over without a card (a port with identical changes). */
  follows?: string | null;
  /** Messages that came in for this card's task while it waited, and LazyWhale's read of them. */
  news?: CardNews | null;
  /** LazyWhale took this card down itself (inbox.cards = auto); it can be put back for a day. */
  restorable?: boolean;
  /** You approved it and the session did not run it within 30 minutes: it is back on the waiting list, to retry or give up. */
  stuck?: boolean;
  /** LazyWhale's brief, written a few seconds after the action is held. */
  brief: ActionBrief | null;
  /** A decision that comes with this action, shown as buttons on its card. */
  choice: ActionChoice | null;
  /** The option the user picked, if they decided by choice. */
  chosen: string | null;
  fresh?: Freshness;
  /** The session's own confidence (0–1) from propose_action, if it gave one. */
  confidence: number | null;
  claims: { claim: string; source: string }[];
  why: string | null;
  /** The ceiling for this class (design doc table). */
  ceiling: Level;
  /** What the auto rules say about this call (autoRules.ts): shown on a card that waits for you. */
  auto?: AutoHint | null;
  /** Why it waits for you, in plain words. */
  reason: string;
  state: ActionState;
  /** Your edited version of the payload, when you approved with changes. */
  editedPayload: string | null;
  /** The text as its readers will see it, when that differs from what is sent: a Slack message with its <@U…> and <#C…> ids as names. Only for showing; what goes out is `payload`. */
  payloadShown?: string;
  rejectReason: string | null;
  result: string | null;
  createdAt: string;
  decidedAt: string | null;
  executedAt: string | null;
  /**
   * A short form in the page's snapshot: an action already decided and not restorable carries only what the lists show
   * (id, task, class, target, one line, state, times); its payload, brief and claims are empty. GET /api/actions/:id and
   * a task page carry the whole action.
   */
  lean?: boolean;
}

export type QueueKind = 'question' | 'permission' | 'screen' | 'answer' | 'action' | 'teardown' | 'task' | 'cron' | 'yours' | 'login' | 'plan' | 'look';

/** A build or test run in the line (app/server/src/plugins/heavy). `since`: when it started, or when it joined the line. */
export interface HeavyRun { task: string | null; cmd: string; since: string }
export interface HeavyView { limit: number; running: HeavyRun[]; waiting: HeavyRun[] }

/** A link a result card lists as a button: a report page, a PR, a ticket (app/server/src/results.ts). */
export interface ResultLink { label: string; url: string }
export type Urgency = 1 | 2 | 3;
export interface QueueOption { id: string; label: string; recommended?: boolean }

/** The last check of a card against the outside world (GitHub, Jira, Slack, the task itself). */
export interface Freshness { status: 'ok' | 'stale' | 'unknown'; note: string; at: string }

/** A plan (app/server/src/plans.ts): a set of outward writes a session hands in, decided on one card. */
export type PlanState = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'cancelled' | 'expired' | 'done' | 'superseded';
/** T1: a mechanical step. T2: text people read. T3: it speaks for you. */
export type PlanTier = 'T1' | 'T2' | 'T3';
export interface PlanItemView {
  /** Its number in the plan, from 1. */
  idx: number;
  kind: string; kindTitle: string; tier: PlanTier; target: string | null; summary: string;
  /** The text it sends, for an item people read or that speaks for you. */
  text: string | null;
  command: string | null;
  /** A ticket's move: the status it leads to, when Jira said. */
  to: string | null;
  /** The items it goes out after. */
  after: number[];
  /** listed: still to go. removed: you took it out. used: it went out on the plan. carded: its call became a card of its own. */
  state: 'listed' | 'removed' | 'used' | 'carded';
  action: string | null;
}
/** The message that reached a plan's task while it waited or ran. */
export interface PlanNews { title: string; text: string; author: string | null; url: string | null; at: string }
export interface PlanView {
  id: string; task: string; title: string; reason: string | null; state: PlanState; hours: number;
  createdAt: string; decidedAt: string | null; expiresAt: string | null;
  /** Approved, and held since a new message reached the task: you continue or cancel it. */
  paused: boolean; news: PlanNews | null; note: string | null;
  items: PlanItemView[];
  /** How many items per catalog action, without those taken out. */
  counts: { kind: string; title: string; n: number }[];
  /** Items still to go. */
  left: number;
  /** The auto rule "Items of an approved plan" is on: approved items go out with no card. Off: each makes its own card. */
  runs: boolean; rule: string;
}

export interface QueueItem {
  /** The one ticket this card is about, when that is certain (a question's task, a land's ticket). */
  ticket?: CardTicket | null;
  /** Made in the turn a LazyWhale follow-up woke the session for (a reminder, a "what now?"): the page lists it under 跟进, apart from what waits on you now. */
  followUp?: boolean;
  id: string;
  /** When LazyWhale last checked the card is still needed, and what it found. */
  fresh?: Freshness;
  kind: QueueKind;
  urgency: Urgency;
  /** The task it belongs to. */
  task: string | null;
  title: string;
  body?: string;
  command?: string;
  options?: QueueOption[];
  /** For a question: the answer LazyWhale suggests from memory. */
  suggest?: AskSuggest | null;
  url?: string;
  source: string;
  createdAt: string;
  meta?: Record<string, unknown>;
  /** You put this card aside (稍后): the ISO time it comes back at, or '' for no set time. Absent when not deferred. */
  deferredUntil?: string;
  /** Put aside because the next move is someone else's (their name): under Deferred, and not counted as waiting for you. */
  waitingOn?: string;
}

export interface TaskEvent {
  id: number;
  task: string;
  /** reply: what the session said at the end of a turn nobody was waiting on (a follow-up, an inbound message): on the timeline, on no card. */
  kind: 'progress' | 'evidence' | 'note' | 'answer' | 'state' | 'action' | 'resource' | 'you' | 'reply';
  title: string;
  text: string | null;
  url: string | null;
  tag: string | null;
  source: string | null;
  at: string;
}

/** What a new task can run on (GET /api/executors). `problem`: why it cannot be used now, in the user's words. */
export interface ExecutorInfo { id: string; title: string; version: string | null; problem: string | null; /** The account, for an agent that can be signed out here. */ who?: string | null; /** It runs on free models only, without the user's own account or a subscription of it. */ free?: boolean; /** Its problem lasts until the user sets something up. */ setup?: boolean }
/** One thing that can do the work: an agent, or a model API of the user's own. `problem`: why it cannot be chosen now. */
export interface AgentChoice { id: string; title: string; model: string | null; problem: string | null; /** As in ExecutorInfo. */ setup?: boolean; free?: boolean; /** An API that answers questions while tasks cannot run on it yet, and nothing else can do both: it may be in use. */ answers?: boolean }
/** What goes on for one agent in the setup guide. `url`: the page to sign in on. */
export interface GuideWork { doing: 'install' | 'signIn'; percent: number | null; url: string | null; error: string | null }
/**
 * A coding agent as the setup guide shows it (app/server/src/core/guide.ts). `state`: what is the one next step. version: there
 * is another one than the plugin knows; problem: `problem` says it and nothing here helps. `tested` is the version that
 * would be installed, `bytes` its download, `command` the same by hand.
 */
export interface GuideAgent {
  id: string; title: string; plugin: string | null;
  state: 'ready' | 'none' | 'install' | 'version' | 'signIn' | 'needsApi' | 'off' | 'problem';
  version: string | null; tested: string | null; bytes: number | null; command: string | null; problem: string | null;
  /** The account, when the agent names it. */ who: string | null; /** As in ExecutorInfo; with `canSignIn` a sign-in gives more. */ free: boolean; canSignIn: boolean; work: GuideWork | null;
}
export interface GuideState { agents: GuideAgent[]; /** macOS's developer tools, or another git. */ git: boolean }
/** What does the work now (GET /api/in-use). `auto`: change by itself when it has no quota left. */
export interface InUse { id: string; auto: boolean; choices: AgentChoice[] }
/** How much of an agent's account is used (GET /api/executors/:id/usage), as the agent itself says; the same as in app/packages/plugin-sdk. What it does not tell is null. */
export interface ExecutorUsage {
  plan: string | null;
  limits: { name: string | null; minutes: number | null; usedPct: number; resetsAt: string | null }[] | null;
  tokens: { total: number | null; peakDay: number | null; streak: number | null; longestStreak: number | null; days: { date: string; tokens: number }[] | null } | null;
}

export interface SessionSummary {
  id: string;
  executor: string;
  /** The task it works for. */
  task: string | null;
  role: string;
  state: 'working' | 'waiting' | 'idle' | 'error' | 'stopped';
  title: string;
  cwd: string;
  target: string | null;
  lastText: string;
  updatedAt: string;
  asleep?: boolean;
  /** The user works in this session himself: it keeps its slot and never sleeps (core/slots.ts). */
  handsOn?: boolean;
  /** Messages LazyWhale keeps for it until a slot is free (an approval, an answer). */
  queued?: number;
  /** Your words that wait for the end of its reply: another agent (`to`) was chosen meanwhile and gets them. `problem`: why it has not got them. */
  kept?: { to: string; said: { text: string; at: string }[]; problem?: string };
}

/** Session slots, for the status tab: who holds one, the limit, what waits (GET /api/slots). */
export interface SlotStatus {
  /** Task sessions whose Claude runs now. */
  awake: number;
  /** Those that hold a slot (working, or quiet for less than the idle time). */
  active: number;
  max: number;
  /** Memory use is over the brake: nothing automatic starts. */
  memoryBrake: boolean;
  memoryPct: number;
  slots: { session: string; task: string; state: string; handsOn: boolean }[];
  /** Tasks the user lined up, in order. */
  upNext: string[];
  /** Sessions with messages kept until a slot frees: task and how many. */
  queued: { session: string; task: string | null; n: number }[];
}

/** What a running session is doing right now: its spinner line in tmux, e.g. "Sublimating… (2m 25s · ↓ 11.2k tokens)". */
export interface SessionActivity { sessionId: string; text: string }

export interface SessionMessage {
  sessionId: string;
  seq: number;
  role: 'user' | 'assistant' | 'tool' | 'system' | 'note';
  text: string;
  at: string;
  /** A step (role tool): what sort it is, and what the agent says it is for, when the executor tells. */
  kind?: StepKind;
  what?: string;
  /** Pictures pasted into the agent's own terminal with this message: their addresses, after the page's base. */
  pictures?: string[];
}
export type StepKind = 'read' | 'edit' | 'run' | 'search' | 'web' | 'agent' | 'other';

/** One line of Settings → Conversations: a task with all its conversations, one without a task, or a day of the main chat. */
export interface PastTalk {
  /** The task's id (M-5), the day (2026-12-31), or k<number> for a conversation without a task. */
  id: string;
  kind: 'task' | 'main';
  task: string | null;
  /** The task is still on record, so its page opens. */
  known: boolean;
  title: string;
  agent: string | null;
  /** How big what is kept is (a task), or how many messages it has (a day of the main chat). */
  bytes: number | null;
  messages: number | null;
  /** How many conversations it is made of: a /clear or a new session starts another. */
  parts: number;
  firstAt: string;
  lastAt: string;
}
/** A piece of one, its end first. A message's sessionId says which of its conversations it is in; `earlier` asks for the piece before. */
/** Phone access (plugins/tailscale): how far it is. */
export interface PhoneAccessState {
  /** Where this Mac stands with Tailscale. */
  mac: 'missing' | 'closed' | 'signed-out' | 'off' | 'starting' | 'approval' | 'tagged' | 'no-names' | 'ready';
  login: string | null; device: string | null;
  /** Why no address leads to LazyWhale: every port is taken, somebody closed it by hand, or Tailscale said no (`error`). */
  problem: 'busy' | 'gone' | 'failed' | null; error: string | null;
  address: string | null;
  /** The same by the full name, when `address` has the one-word one. */
  full: string | null;
  https: { able: boolean; on: boolean };
  /** The phones signed in with the same account. */
  phones: { name: string; online: boolean; openedAt: string | null }[];
  /** Phones are there, but only of other accounts. */
  strangers: boolean;
}
/** A browser that may change something (app/server/src/core/browsers.ts). `here`: the one that asks. */
export interface AllowedBrowser { id: string; name: string; at: string; seen: string; here?: boolean }
/** Notifications on the user's phones (app/server/src/push.ts). `key`: what a phone's browser joins with. */
export interface PhonePush { key: string; phones: { id: string; name: string; addedAt: string }[] }
/** Exporting conversations (plugins/history): the one that runs, the last one, and the look for passwords. */
export interface TalkExportState {
  job: { stage: 'write' | 'zip'; done: number; total: number; title: string } | null;
  /** `own`: Downloads could not be written, so it is in the plugin's folder. `gone`: the file was moved or deleted. */
  last: { name: string; bytes: number; conversations: number; hidden: number; missing: number; failed: string[]; own: boolean; gone: boolean } | null;
  failure: string | null;
  /** `key`: for which choice of conversations. */
  check: { key: string; done: number; total: number; found: number; failed: number } | null;
}

export interface PastTalkPage { talk: PastTalk; messages: SessionMessage[]; entries?: DispatchEntry[]; earlier: string | null }

/** One line of the conversation with the dispatcher (the chat box when no task is open). */
export interface DispatchEntry {
  id: number;
  role: 'you' | 'lazywhale';
  text: string;
  task: string | null;
  pending?: boolean;
  at: string;
  /** Where it was said: null on the LazyWhale page, else the task page it was typed on. */
  scope?: string | null;
  /** The session's own words behind a summed-up reply. */
  detail?: string | null;
}

/** Something on the machine that no live task owns. Listed for you; never removed without your click. */
export interface Orphan {
  id: string;
  kind: 'worktree' | 'wt-dir' | 'tmux' | 'claude' | 'task-dir';
  path: string;
  detail: string;
  /** LazyWhale can remove it itself (its own leftovers); otherwise the command to run is shown. */
  removable: boolean;
  command: string | null;
  sizeMb: number | null;
  ageDays: number | null;
}

/** Where something that happened outside came from (a review request, a mention, a DM, an email): the name of a connector's part, as its plugin declares it (`slack`, `jira`). */
export type SignalSource = string;
/** What the message watcher looks at: a source, or a part whose messages are shown as another's (`channels`, which reads whole Slack channels, as Slack's). */
export type WatchId = string;
/** How often a watched item may be looked at, in minutes, when the user picks it (Settings → Message watcher); 0 is automatic. */
export const WATCH_EVERY: readonly number[] = [5, 15, 30, 60];
/**
 * reply: someone answered in a Slack or email thread you took part in. mail: an email from a person with you in To;
 * cc: the same with you only in Cc. channel: a message in a Slack channel LazyWhale reads in full, not addressed to you.
 */
export type SignalKind = 'review_request' | 'mention' | 'assigned' | 'comment' | 'dm' | 'pr_activity' | 'reply' | 'mail' | 'cc' | 'channel';
/**
 * Where a message sits on the Messages tab: it needs you, worth a look, for your information, a task of LazyWhale's is on
 * it (lazywhale), or already done.
 */
export type SignalBucket = 'you' | 'check' | 'fyi' | 'lazywhale' | 'done';
export interface Signal {
  /** Stable id from the source: "gh:review:owner/repo#12", "jira:comment:INC-1:10234", "slack:C123/1730000000.1234". */
  id: string;
  source: SignalSource;
  kind: SignalKind;
  title: string;
  text: string;
  url: string | null;
  author: string | null;
  at: string;
  /** What it is about, for matching a task: "review:OPS-1", "gh:repo#12", "jira:INC-1", "slack:C/ts". */
  sourceKey: string | null;
  /** new → being routed; routed = passed to a live task; task = became a (suggested) task; note = for you to read;
   * handled = you already answered it yourself (Slack reply, Jira comment, GitHub review); seen = before LazyWhale watched, or you dismissed it. */
  state: 'new' | 'routed' | 'task' | 'note' | 'handled' | 'seen';
  task: string | null;
  /** The state of that task now, when it has one (null once the task is gone). */
  taskState?: TaskState | null;
  /** One line from LazyWhale: why it went where it went. */
  why: string | null;
  /** While it is being routed (state new), when LazyWhale got it over a minute after it was written (`at`): when it got it. */
  receivedAt?: string;
  /**
   * How a message under Done got there, when it is one you can still look up: you marked it seen, you handed it to
   * LazyWhale, or LazyWhale judged it needs nothing from you (`ignored`: it was never shown, and can be brought back).
   */
  closed?: 'seen' | 'handed' | 'ignored';
  /** 0-100 from its source, kind and urgency (app/server/src/signals/rank.ts); higher comes first. */
  priority: number;
  bucket: SignalBucket;
  /** The conversation it belongs to (its Slack thread or DM, ticket, PR or page). */
  conversation: string;
  /** The category of the watched channel it came from (signals.slackChannels), e.g. "alerts"; null for other messages. */
  category?: string | null;
}

/** One message of a conversation, as written. */
export interface ConversationMessage { id: string; author: string | null; text: string; at: string; url: string | null }

/** Messages about one thing (app/server/src/signals/conversations.ts): the last three as written, a summary of the rest. */
export interface Conversation {
  key: string;
  source: SignalSource;
  title: string;
  url: string | null;
  /** Every message LazyWhale saw in it. */
  count: number;
  recent: ConversationMessage[];
  /** How many came before `recent`. */
  earlier: number;
  summary: string | null;
  firstAt: string;
  lastAt: string;
}

/**
 * Whether a claude.ai connector a watcher reads through is set up in the user's Claude Code (app/server/src/signals/connectors.ts,
 * `claude mcp get`). ok: connected; missing: not added at all; auth: added but needs a login; failed: added but did not
 * connect; unknown: the check itself did not work.
 */
export interface ConnectorHealth {
  /** slack, gmail or atlassian. */
  id: string;
  label: string;
  state: 'ok' | 'missing' | 'auth' | 'failed' | 'unknown';
  /** The server name Claude Code knows it by ("claude.ai Gmail"), when found. */
  server: string | null;
  /** One plain sentence: what the check found and what to do. */
  text: string;
  /** Where to fix it: the claude.ai connector settings page. */
  fixUrl: string | null;
  /** Or the command that fixes it in a terminal. */
  fixCommand: string | null;
  checkedAt: string;
}

/** What an app connected on the page itself asks for: a mail address and a code made for this at the mail service. */
export interface AppConnect { example: string; code: string; steps: string[]; url: string }
/** Something the app needs to know about the user; `value` null: still missing. */
export interface AppSetup { key: string; title: string; steps: string[]; example: string; value: string | null }
/** How an app is signed in: through Claude, with a token, on a sign-in page, with an address and a code given on the page, by its own program on this Mac, or some way of its plugin's own. */
export type SignInWay = 'claude' | 'token' | 'oauth' | 'code' | 'cli' | 'own';
/** What an app is for: the Connectors page groups by it. */
export type ConnectorCategory = 'chat' | 'mail' | 'work' | 'code' | 'design' | 'other';
/**
 * An app a coding agent's account is connected to (app/server/src/core/borrowed.ts). signIn: the agent's maker offers it,
 * and the account has not signed in to it. own: an MCP server the user set up in the agent, not a connection of the account.
 */
export interface BorrowedApp { id: string; name: string; state: 'ok' | 'signIn' | 'failed' | 'off'; own?: boolean }
/** `problem`: why the list is missing or may be old. `at`: when it was read; null: not yet. */
export interface BorrowedAccount { id: string; who: string | null; apps: BorrowedApp[]; problem: string | null; at: string | null }
/** `lists` false: this agent has no list of connected apps. `manageUrl`: where the user connects more. */
export interface BorrowedAgent { id: string; title: string; lists: boolean; manageUrl: string | null; accounts: BorrowedAccount[] }
/** GET /api/borrowed. `looking`: a look goes on, ask again soon. */
export interface BorrowedState { agents: BorrowedAgent[]; looking: boolean }
/** One sign-in on the Connectors page (app/server/src/plugins/watchers/connections.ts). It may bring several things: Atlassian has Jira and Confluence. */
export interface AppConnection {
  id: string;
  name: string;
  category: ConnectorCategory;
  /** Whether it can be reached, watched or not. starting: nobody asked it yet; off: its plugins are off; none: not connected yet; setup: something has to be filled in or installed first. */
  state: 'ok' | 'bad' | 'retrying' | 'starting' | 'off' | 'none' | 'setup';
  /** All it needs is you to sign in: said plainly, not as a fault. */
  signedOut: boolean;
  /** The account it reads as, when LazyWhale knows it. */
  account: string | null;
  /** How it is connected. */
  via: { kind: SignInWay; text: string };
  /** What is wrong, or what a working one misses, in plain words; null when there is nothing to say. */
  text: string | null;
  /** The message behind `text`, as the program gave it, when it says more. */
  detail: string | null;
  fixUrl: string | null;
  fixCommand: string | null;
  lastOkAt: string | null;
  /** Where its sign-in is kept and ended, when that is not this page. */
  manageUrl: string | null;
  /** What it brings. `on`: its plugin is on; `watched`: the message watcher looks at it. */
  parts: { id: WatchId; title: string; /** Its name is worth showing beside what it reads (Jira, Confluence). */ named?: boolean; reads: string[]; on: boolean; watched: boolean }[];
  connect: AppConnect | null;
  setup: AppSetup[];
}
/** One line of Settings → Message watcher: something with new messages to look at, and how often. */
export interface WatchItem {
  id: WatchId;
  title: string;
  reads: string[];
  /** Its row on the Connectors page, and how that one is doing. */
  app: string;
  appName: string;
  appState: AppConnection['state'];
  signedOut: boolean;
  /** Its name under its app (Jira under Atlassian); null when the app has no parts with names. */
  part: string | null;
  on: boolean;
  /** Minutes the user picked; 0: automatic. */
  every: number;
  /** What automatic comes to now, in minutes. */
  auto: { min: number; max: number };
  /** What can be picked: never faster than the app allows. */
  choices: number[];
  /** Each look runs Claude once. */
  costs: boolean;
  lastOkAt: string | null;
  nextAt: string | null;
  running: boolean;
  error: string | null;
  /** Why it is not looked at now, when the app itself said so (WatchHealth.problem). */
  problem: WatchHealth['problem'];
}
/** One key a tool server takes: a variable of its program, or a header of its address. Its value lives in the Keychain. */
export interface ToolKey { where: 'env' | 'header'; name: string }
/** How a model API is spoken to: OpenAI Chat Completions, OpenAI Responses, Anthropic Messages. */
export type ApiFormat = 'chat' | 'responses' | 'messages';
/** A company (or a program on this Mac) whose models can be used with a key (app/server/src/core/apiProviders.ts). */
export interface ApiProvider {
  id: string;
  title: Text;
  /** On this Mac: no key, no cost. */
  local: boolean;
  /** Where a key is made. */
  keyPage: string | null;
  /** One address, or one per region: a key of one is not good for the other. */
  sites: { id: string; title: Text; base: string }[];
}
/** What the user fills in to add a model API. `provider` 'custom': url and format too. */
export interface ApiDraft { provider: string; site?: string; name?: string; url?: string; format?: ApiFormat; key?: string; model?: string }
/** The models it offers (null: it does not say), so that one can be picked. */
export interface ApiModels { models: string[] | null }
export interface ApiSpend { calls: number; failed: number; tokens: number; /** US dollars the provider named itself. */ said: number; /** US dollars worked out from the price list. */ worked: number; /** Calls whose cost is not known. */ unknown: number }
/** A model API the user added (core/modelApis.ts). The key stays in the Keychain. */
export interface ModelApi {
  id: string;
  name: string;
  provider: string;
  site: string | null;
  format: ApiFormat;
  /** The address its calls go to. */
  base: string;
  model: string;
  hasKey: boolean;
  /** The last test: did the model call the tool it was asked to? A task needs that. */
  tools: boolean;
  error: string | null;
  detail: string | null;
  checkedAt: string | null;
  today: ApiSpend;
  month: ApiSpend;
}
export interface ModelApis { providers: ApiProvider[]; list: ModelApi[]; /** The day of the price list costs are worked out from. */ pricesAt: string }
export interface ApiBalance { amount: number; currency: string }

/** What a pasted link, command or JSON was read as (core/toolPaste.ts), before anything is started. */
export interface ToolDraft {
  name: string;
  kind: 'http' | 'stdio';
  /** http: the address. A key in it is written ${NAME}. */
  url?: string;
  /** stdio: the program and its arguments, run on this Mac without a shell. */
  command?: string;
  args?: string[];
  /** The keys it names, with the value when the pasted text had one. */
  keys: (ToolKey & { value?: string })[];
}
/** The keys that end up in the program's command line, where every account on this Mac can read them while it runs. */
export const keysInCommand = (d: ToolDraft): string[] => (d.kind === 'stdio' ? d.keys.map((k) => k.name).filter((n) => [d.command ?? '', ...(d.args ?? [])].some((a) => a.includes(`\${${n}}`))) : []);
/** One tool of an added server, as the page shows it. */
export interface AddedTool {
  name: string;
  description: string;
  /** What the tool says of itself; shown, never trusted. */
  saysReadOnly: boolean;
  /** Runs without a card. */
  released: boolean;
  /** It was released, and its definition changed since: it asks again. */
  changed: boolean;
}
/** A tool server the user added on the Connectors page (core/addedTools.ts). */
export interface AddedServer {
  id: string;
  name: string;
  kind: 'http' | 'stdio';
  /** The address, or the whole command line. */
  where: string;
  keys: ToolKey[];
  /** The user signs in to it in the browser. */
  login: boolean;
  /** That sign-in ran out: only signing in again helps. */
  signedOut: boolean;
  on: boolean;
  /** Which tasks get its tools. */
  scope: 'all' | string[];
  tools: AddedTool[];
  error: string | null;
  detail: string | null;
  checkedAt: string | null;
}
/** What is left to do before a local tool works: in words, with a button that opens it on the Mac (or a link). */
export interface LocalToolStep { id: string; text: string; button: string; link?: string; /** It ends with a key typed in on the page. */ key?: boolean }
/** A tool on this Mac that LazyWhale can set up itself (app/server/src/core/localTools.ts). */
export interface LocalTool {
  id: string;
  name: string;
  about: string;
  /** off: not set up; failed: installing it went wrong; step: something is left for the user; ready: tasks have it while `on`. */
  state: 'off' | 'installing' | 'failed' | 'step' | 'ready';
  step: LocalToolStep | null;
  on: boolean;
  tools: number;
  /** What the user allowed without a card. */
  sites: { task: string; site: string }[];
  error: string | null;
  detail: string | null;
  checkedAt: string | null;
}
/** What adding a link answers when it wants a sign-in: the page to open, and the key to ask by how it went. */
export interface ToolSignIn { signIn: { key: string; url: string } }
export interface ToolSignInState { state: 'waiting' | 'ok' | 'failed'; error: string | null; detail: string | null; server: string | null }
/** What a test of one connection found. */
export interface ConnectionTest { ok: boolean; text: string; account: string | null }

/** One watcher (app/server/src/signals/hub.ts): how it is doing and when it looks next. */
export interface WatchHealth {
  source: WatchId;
  label: string;
  /** starting: not looked yet; ok; retrying: the last look failed; down: several in a row failed; off: turned off in config. */
  state: 'starting' | 'ok' | 'retrying' | 'down' | 'off';
  running: boolean;
  lastLookAt: string | null;
  lastOkAt: string | null;
  nextAt: string | null;
  /** The wait after the last good look. It adapts: back to minMs after new messages, longer after each quiet look, never past maxMs. */
  everyMs: number;
  /** The range everyMs moves in at this time of day (shorter in work hours); absent for a fixed cadence. */
  minMs?: number;
  maxMs?: number;
  /** Good looks in a row that brought nothing new (they lengthen the wait). */
  quiet?: number;
  failures: number;
  error: string | null;
  /** The app's own answer, when that is why it is not looked at now. sign-in: it no longer takes the login, and the looks stopped until the user signs in; rate-limit: it asked to wait until nextAt. */
  problem?: 'sign-in' | 'rate-limit' | null;
  /** New messages from the last good look. */
  fresh: number;
  /** The connector it reads through, when it reads through one (not with an API token); null before the first check. */
  connector?: ConnectorHealth | null;
}

/** `link`: where to fix it (the status strip makes the name a link when it is bad). */
export interface Health { state: 'ok' | 'bad' | 'off' | 'unknown'; text: string; link?: string | null }

/** One check of something LazyWhale or its sessions need to reach. The connections panel shows it under its service. */
export interface Connection {
  /** Full name, as the top bar and the doctor say it. */
  name: string;
  health: Health;
  /** The service it belongs under: network, ai, github, slack, gmail or atlassian. Without one it stands alone. */
  of?: string;
  /** The service's own check (signed in, connector connected), shown on the service's row. */
  own?: boolean;
  /** Its name under the service, when the full one would repeat it. */
  short?: string;
  /** Everything needs it, it is no app's: shown first on the Connectors page, where each app has a row of its own. */
  base?: boolean;
}

/** One commit as a release note (scripts/commit-msg.mjs reads the message): what the Update page shows. */
export interface ReleaseNote {
  sha: string; subject: string; author: string; at: string;
  new: string[]; changed: string[]; fixed: string[];
  /** Things the user must do by hand after updating. */
  after: string[];
  /** What a user would not notice in use but an engineer wants to know: refactors, tests, how something is built. */
  internal: string[];
  /** Body lines of a message that does not follow the format (older commits, squash merges). */
  plain: string[];
  /** Installed commits only: it came with the last update. */
  fresh?: boolean;
}
/** The Update page: what origin has that is not installed, and what is installed (newest first). */
export interface UpdateNotes { pending: ReleaseNote[]; /** On a branch of your own: what origin/<main> has that the branch has not merged. */ pendingMain: ReleaseNote[]; installed: ReleaseNote[]; lastUpdate: { from: string; to: string; at: string } | null }

/** LazyWhale's own code: what is running, and what origin has that it doesn't. */
export interface UpdateInfo {
  /** Not a Git checkout (the Mac app's engine, or a copy of the program): LazyWhale has nothing to look for, whoever put it here updates it. */
  copy?: boolean;
  /** The commit the server started on (short sha). */
  version: string;
  /** It runs inside the Mac app, which updates itself from its menu. */
  inApp?: boolean;
  /**
   * The branch LazyWhale follows: the one its checkout is on (or `update.branch` when the config pins one). Empty on a
   * detached HEAD.
   */
  branch: string;
  /** origin has that branch. A branch only on this Mac has no updates to look for. */
  tracked: boolean;
  /** Commits on origin/<branch> that are not here yet. */
  behind: number;
  /** Commits here that origin/<branch> does not have. With `behind` as well, the two have split: no fast-forward. */
  ahead: number;
  /** The main line everyone's LazyWhale comes from (`update.main`, master). */
  main: string;
  /**
   * On a branch other than `main`: commits on origin/<main> that this branch has not merged yet. The Updates page
   * offers to merge them in. 0 on `main` itself (there `behind` says it) and on a detached HEAD.
   */
  mainBehind: number;
  commits: { sha: string; subject: string }[];
  checkedAt: string | null;
  state: 'idle' | 'updating';
  error: string | null;
  /** How the last update ended, shown once after the restart. */
  last: string | null;
  /** That line says the update worked. */
  lastOk?: boolean;
}

export interface Status {
  update?: UpdateInfo;
  /** Which build of the page the server came up with; it changes with an update (app/server/src/core/pageStamp.ts). */
  page?: string;
  access: Connection[];
  machine: { cpuPct: number; memUsedPct: number; memTotalGb: number; diskFreeGb: number; diskTotalGb: number; claudeProcs: number; /** 1-minute load average, the number of cores, and swap in use (GB). */ load?: number; cores?: number; swapGb?: number } | null;
  claudeUsage: {
    usedPct: number | null; resetsAt: string | null; week?: { usedPct: number | null; resetsAt: string | null } | null;
    /** When a session last reported it. */
    at?: string | null;
    /** The Claude account the sessions on this machine are signed in to (name fields of Claude Code's own config file; no token). */
    account?: { name: string | null; email: string | null; org: string | null } | null;
  } | null;
  /** How many auto rules are switched on, of how many (autoRules.ts): the "Auto 5/10" at the top of the page. */
  /** How much Claude Code's sessions ask before a step. */
  permission?: PermissionLevel;
  auto?: { on: number; total: number; narrowed?: number; /** The broad row (autopilot) is on. */ pilot?: boolean };
  /** Watch only (LAZYWHALE_OBSERVE=1): this LazyWhale reads and changes nothing; the page says so. */
  observe?: boolean;
  /** Events in the inbox not handled yet, and how the last 立即同步 ended. */
  inbox?: { waiting: number; syncing: boolean; /** How long a conversation must stay quiet before its messages are handled together, and the longest a message waits. */ quietSec?: number; maxWaitSec?: number; last: (SyncResult & { at: string }) | null };
  memory?: MemoryStatus;
  /** LazyWhale's own use of this Mac against its budgets (app/server/src/core/budget.ts), read every minute. */
  budget?: BudgetStatus;
  updatedAt: string;
}

/** One line of the doctor report (app/server/src/core/doctor.ts). */
export interface DoctorCheck { level: 'ok' | 'warn' | 'bad'; text: string; fix?: string }
/** How this LazyWhale is set up: the settings against their schema, what it needs on this Mac, its sign-ins, its plugins. */
export interface DoctorReport {
  configFile: string;
  observe: boolean;
  config: { level: 'error' | 'warn'; key: string; text: string }[];
  checks: DoctorCheck[];
  plugins: { id: string; name: Text; state: 'running' | 'off' | 'failed'; core: boolean; why: string | null; tools: string[]; cards: string[] }[];
  bad: number;
  warn: number;
  at: string;
}

export const BUDGET_IDS = ['cpu', 'rss', 'loop', 'snapshot', 'push', 'llm', 'children', 'db'] as const;
export type BudgetId = (typeof BUDGET_IDS)[number];
/**
 * One budget: the reading, its unit, the limit, and since when it has been over (null: within it). cpu is this
 * server's own CPU over the last minute (the limit is lower while no LazyWhale page is open); loop is the event loop's
 * p99 delay; snapshot the last full page snapshot; push the average live update over 10 minutes; llm the background
 * model calls running; children this server's child processes; db the database with its write-ahead log.
 */
export interface BudgetReading { id: BudgetId; value: number; unit: '%' | 'MB' | 'ms' | 'KB' | ''; limit: number; overSince: string | null }
export interface BudgetStatus { readings: BudgetReading[]; viewers: number; at: string }

/** One setting of a plugin (the plugin SDK's SettingDef) and its value. */
export type PluginSetting = { key: string; title: Text; description?: Text } & (
  | { type: 'boolean'; default: boolean; value: boolean }
  | { type: 'number'; default: number; value: number; min?: number; max?: number }
  | { type: 'text'; default: string; value: string; placeholder?: Text }
  | { type: 'choice'; default: string; value: string; options: { value: string; label: Text }[] });

export type LogLevel = 'info' | 'warn' | 'error';
/** One line of the log (app/server/src/core/log.ts). `from`: a module of LazyWhale's, or a plugin's id. */
export interface LogLine { at: string; level: LogLevel; from: string; text: string; data?: Record<string, unknown>; /** The plugin's call it was written in. */ call?: string; task?: string }

/** A plugin of the server (app/server/src/plugins/<id>, docs/PLUGINS.md), as Settings → About lists it. */
export interface PluginInfo {
  id: string;
  name: Text;
  description: Text;
  /** Part of LazyWhale: it cannot be turned off. */
  core: boolean;
  /** Turned on. One that is on can still have failed, or be held back (`error` says why). */
  on: boolean;
  /** On its way out: the page does not list it. */
  retiring?: boolean;
  state: 'running' | 'off' | 'failed';
  error: string | null;
  /** It runs, but something only the user can give is missing (ctx.health). */
  needs?: string | null;
  /** The requests it answers on the bus, the topics it listens to, and its HTTP routes. */
  offers: string[];
  listens: string[];
  routes: string[];
  /** Its settings file in the config home, when it has settings (plugins/<section>.json). */
  settingsFile: string | null;
  /** Its MCP tools, the kinds of card it makes, and the plugins it needs (all gone while it is not running). */
  tools?: string[];
  cards?: string[];
  requires?: string[];
  /** The agents it lets tasks run on. Such a plugin is listed on the Models page, not among the plugins. */
  agents?: { id: string; title: string }[];
  /** The apps it reads. Such a plugin stands on the Connectors page while it is on. */
  connectors?: string[];
  /** Its own settings, with what each is set to; the page draws them. */
  settings?: PluginSetting[];
  /** Set for a plugin in the extension host, a process beside the server: its own details. */
  hosted?: { version: string; builtIn: boolean; /** The group it runs in. */ process: string; pid: number | null; /** The last exception it did not catch; it goes on. */ lastError: string | null; permissions: string[] };
}

/** A plugin on the main branch of LazyWhale's repository, as its manifest describes it (app/server/src/core/pluginCatalog.ts). */
export interface CatalogPlugin {
  id: string; name: Text; description: Text; version: string; tags: string[];
  kinds: ('agent' | 'connector' | 'tools')[];
  permissions: string[];
  /** This LazyWhale could run it. */
  fits: boolean;
  /** Its folder on GitHub, at the commit the list is from. */
  url: string;
}
/** `at`: when GitHub last said that `commit` is the newest. `problem`: why it could not be asked now; the list is the last one. */
export interface PluginCatalog { repo: string; commit: string | null; committedAt: string | null; at: string | null; plugins: CatalogPlugin[]; problem: 'offline' | 'limit' | 'answer' | null }

/** What a plugin in the extension host did in the last `days`, and what runs for it now (app/server/src/core/pluginUsage.ts). */
export interface PluginUsage {
  days: number; calls: number; failed: number; avgMs: number;
  slowest: { what: string; ms: number } | null;
  model: { calls: number; failed: number; costUsd: number; tokens: number };
  /** `cpu`: percent of one core. */
  programs: { name: string; pid: number; cpu: number; memoryMb: number }[];
  /** The process it shares with `others` more plugins. */
  process: { cpu: number; memoryMb: number; others: number } | null;
}

/**
 * One checkout of a code repo inside a task's folder (app/server/src/ledger.ts checkoutsOf). `place` follows the
 * workspace's layout: `<repo>/` (main), `ports/<line>/<repo>/` (port), `review/<repo>-pr<N>/<repo>/` (review),
 * `scratch/wt/<name>/` (scratch); `other` is anywhere else, also outside the folder (a session's scratchpad).
 */
export interface Checkout {
  path: string; repo: string; place: 'main' | 'port' | 'review' | 'scratch' | 'other';
  /** A whole clone of its own, not a worktree of a repo clone in the main checkout. */
  clone: boolean;
  /** The branch, or null when detached; `head` is the short commit. */
  branch: string | null; head: string | null;
  /** Tracked files changed and not committed; commits on no remote. */
  dirty: number; unpushed: number;
}

/** A web page the task made for the user: a file on this Mac. */
export interface TaskPage { path: string; title: string; /** When it last changed. */ at: string }

export interface TaskDetail {
  task: TaskSummary;
  events: TaskEvent[];
  resources: Resource[];
  actions: ActionItem[];
  sessions: SessionSummary[];
  /** The task's LazyWhale chat (概况 tab). */
  chat: DispatchEntry[];
  /** The newest first. */
  pages: TaskPage[];
  /** Its conversations as kept on this Mac for good; null before the first turn. */
  kept: { count: number; bytes: number; lastAt: string } | null;
}

/** The folder the user's projects are in, as Settings shows it. `fixed`: the config file names a repo instead. `first`: the one LazyWhale starts with. */
export interface Projects { path: string; first: string; fixed: boolean; problem: string | null }

/** ask: before each step; risky: only before the steps of core/risky.ts; all: never (Claude Code's bypass). What goes out is the action gate's in each. */
export type PermissionLevel = 'ask' | 'risky' | 'all';
/** The longest `ownRules`, and the most `neverRun` entries. */
export const OWN_RULES_MAX = 1000, NEVER_RUN_MAX = 50;
export interface Settings {
  /** The language of the page and of everything LazyWhale and its Claude calls write to you: a language file's name (en, zh, …). */
  lang: string;
  /** What was picked for it: a language file's name, or 'system' (this computer's language, the one to start with). */
  langChoice: string;
  /** How many review tasks may hold a session at once (the `review` tag's limit). */
  reviewLimit: number;
  /** How many builds and test runs of task sessions go at once; the rest wait in line (scripts/lazywhale-heavy). */
  heavyLimit: number;
  /** Notifications on this computer. A phone has its own switch (push.ts). */
  notify: boolean;
  /** The folder the user's projects are in; '' is the first one (app/server/src/projects.ts). Changed with /api/projects, which checks it. */
  projects: string;
  /** report_done with something left (`left`) keeps the task open: it sleeps when idle instead of being cleaned up. */
  keepUnfinished: boolean;
  /** A direct question to you (signal verdict `ask`) starts its reply task at once, and its session only reads until you take part; off (the default), the task waits for Start. */
  autoReply: boolean;
  /** A message one Claude Code session sends another reaches it with no question in its terminal (crossSessionInbound); off, Claude Code decides per message. On by default. */
  sessionMessages: boolean;
  /** Rules of the user's own, told to every session (templates.ts sessionRole); '' by default. */
  ownRules: string;
  /** Commands no session may run (app/server/src/core/neverRun.ts): a program, or a program and words after it. None by default. */
  neverRun: string[];
  /** What was chosen on the page; null: not yet, and then the config file's claude.skipPermissions and what an older install had decide (app/server/src/settings.ts permissionLevel). */
  permission: PermissionLevel | null;
  /** Before there were levels: false is 'all'. Read, never set. */
  askFirst: boolean;
  /** Memory writes notes by itself, each change listed with an Undo (app/server/src/memory.ts noteAuto); off, every note waits for you to confirm it. On by default. */
  memoryAuto: boolean;
  /** The message watcher as a whole; off, nothing looks for new messages. */
  watching: boolean;
  /** Which items it looks at (slack, channels, gmail, github, jira, confluence …). The config file only says how each starts. */
  channels: Partial<Record<WatchId, boolean>>;
  /** How often, in minutes, for the items where the user picked it (WATCH_EVERY); the others are automatic. */
  watchEvery: Partial<Record<WatchId, number>>;
  /** The terminal's colors: the UI style's own (light and dark), LazyWhale's dark palette, or Solarized (light, dark, or following the system like iTerm). */
  termTheme: TermTheme;
  /** The UI style (a folder under themes/ or the user's themes folder, app/server/src/themes.ts): 'lazywhale', the one LazyWhale comes with, by default. */
  uiTheme: string;
  /** The daily status (Work stats tab on the LazyWhale page): every day at `dailyStatusAt`, this Mac's local time, for the day before. */
  dailyStatus: boolean;
  /** 0–23; 8 (8 a.m.) by default. */
  dailyStatusAt: number;
  /** Plugins turned on or off on the page, by id. One not here follows the config file (`plugins`), then its own default. */
  plugins: Record<string, boolean>;
  /** What the plugins' own settings (PluginInfo.settings) are set to, by plugin; one not here has its default. */
  pluginSettings: Record<string, Record<string, boolean | number | string>>;
  /** What the user filled in about themselves on the Connectors page (me.email, me.slackUserId); wins over the config file. */
  filled: Record<string, string>;
  /** Which pet (a folder under pets/ or the user's pets folder, app/server/src/pets.ts). */
  pet: string;
  /** Where it shows: on the desktop, above every app (desktop/, a small window of its own), or inside the page. */
  petWhere: PetWhere;
  /** Its size, in percent of the pet's own size (60-160). */
  petScale: number;
  /** How often it says something on its own: chatty, now and then (normal), only when something needs you (quiet), never (off). */
  petSpeech: 'chatty' | 'normal' | 'quiet' | 'off';
  /** Its motion (breathing, hops, small gestures); off keeps it still. The system's reduced-motion choice also stops it. */
  petMotion: boolean;
  /** Hidden until this time (ISO), from its menu: for an hour, or for the rest of the day. null: shown. */
  petHiddenUntil: string | null;
  /** Which speech recognizer voice input uses: Qwen3-ASR with whisper.cpp as its fallback (the default), or whisper.cpp alone. Without Apple silicon it is always whisper.cpp. */
  voiceEngine: VoiceChoice;
  /** The keyboard shortcuts you can change (Settings → Shortcuts; app/shared/src/shortcuts.ts). '' = off. */
  shortcuts: Shortcuts;
  /** Several Claude accounts (app/server/src/core/accounts.ts, Settings → Accounts). With one account nothing here is used. */
  accounts: AccountSettings;
}

export interface AccountSettings {
  /** Who switches: LazyWhale, by `strategy` (auto), or you, by picking `manual`. */
  mode: AccountMode;
  /** The id of the account you picked; it counts only when `mode` is manual. '' or one a task may not use = the primary. */
  manual: string;
  /** Which strategy decides the order the accounts are used in (AccountStrategy.id). */
  strategy: string;
  /** Emails of added accounts task sessions may not use now. The primary (this Mac's login) cannot be turned off. */
  off: string[];
  /** Percent used (the higher of the 5-hour window and the week) at which a task moves on to the next account. */
  switchAt: number;
  /** Percent used of the primary at which tasks pause, so the rest is kept for messages and reports. */
  pauseAt: number;
}
export type AccountMode = 'auto' | 'manual';
/** One limit of an account: percent used and when it starts over. */
export interface AccountLimit { usedPct: number; resetsAt: string | null }
export interface ClaudeAccount {
  /** 'mac' for this Mac's own login, else the id LazyWhale gave the account when it was added. */
  id: string;
  email: string; org: string | null; plan: string | null;
  /** This Mac's own login: what `claude` in your terminal uses. */
  mac: boolean;
  /** The one whose connectors LazyWhale uses and that makes the reports: this Mac's login unless the user chose another. */
  primary: boolean;
  /** Task sessions may use it. */
  on: boolean;
  five: AccountLimit | null; week: AccountLimit | null;
  /** false = it has to be signed in again before a session can use it. */
  signedIn: boolean;
  /** When Claude Code will ask for a new sign-in; null = it gave no date. */
  expiresAt: string | null;
  /** When a session or background call last reported its usage; null = none has yet. */
  usageAt: string | null;
}
/** A way to spread tasks over the accounts, in words (app/server/src/core/accountStrategy.ts). */
export interface AccountStrategy { id: string; name: string; about: string; isDefault: boolean; /** The rules in order. */ steps: { id: string; text: string }[] }
/** Which account the next task session gets, or that tasks pause. `step` is the strategy's step that decided it; null = you picked the account, or there is only one.
 *  `picked`: the account you picked is what pauses them, so another one may still have room; null = none has. */
export type AccountChoice =
  | { kind: 'use'; id: string; email: string; step: string | null }
  | { kind: 'pause'; until: string | null; picked: { email: string; primary: boolean; signedIn: boolean } | null };
export interface AccountsState {
  list: ClaudeAccount[];
  choice: AccountChoice | null;
  /** Who switches, and the id of the account tasks use when that is you. */
  mode: AccountMode; manual: string;
  /** The id of the strategy in use, and every strategy there is. */
  strategy: string; strategies: AccountStrategy[];
  /** A sign-in in progress: open `url`, sign in as the account, paste the code the page shows. */
  signIn: AccountSignIn | null;
  /** Tasks you told to go on while tasks are paused. */
  goOn: string[];
}
export interface AccountSignIn { state: 'starting' | 'code' | 'checking' | 'failed'; url: string | null; error: string | null; /** The account being signed in again; null = a new one. */ again: string | null }

export const TERM_THEMES = ['ui', 'lazywhale', 'solarized', 'solarized-light', 'solarized-dark'] as const;
export type TermTheme = (typeof TERM_THEMES)[number];

export interface Snapshot {
  settings: Settings;
  tasks: TaskSummary[];
  queue: QueueItem[];
  actions: ActionItem[];
  sessions: SessionSummary[];
  status: Status;
  dispatch: DispatchEntry[];
  orphans: Orphan[];
  templates: TemplateInfo[];
  /** Signals from the last 3 days. */
  signals: Signal[];
  /** The conversations those signals belong to, by key. */
  conversations: Record<string, Conversation>;
  /** Each watcher's health (app/server/src/signals/hub.ts). */
  watch: WatchHealth[];
}

/** Where a click on a desktop notification takes you: a task page, a tab of the LazyWhale page, or a settings section. */
export type NoteLink = { page: 'task'; id: string } | { page: 'inbox'; tab: 'now' | 'signals' | 'status'; task?: string } | { page: 'settings'; section: string } | { page: 'machine' };

/**
 * One desktop notification (app/server/src/notify.ts). The same `tag` replaces an earlier one instead of adding a second,
 * and still alerts again. `ack`: the page answers whether the browser showed it (the settings page's test).
 */
export interface DesktopNote { title: string; subtitle: string | null; body: string; tag: string; link: NoteLink; ack?: string }

/**
 * Browser → server messages on /ws. `missed`: a notification this page could not show after all; it goes elsewhere.
 * `shown`: the answer to a note with `ack`: the browser showed it (ok), or failed with `error`.
 */
export type PageMessage = { type: 'notifier'; on: boolean; /** The page is in the Mac app's window; `denied`: macOS does not allow it. */ app?: boolean; denied?: boolean; missed?: DesktopNote } | { type: 'shown'; ack: string; ok: boolean; error?: string }
  /** What this connection is (a LazyWhale page or the pet window) and whether it can be seen now; sent on connect and on every change. */
  | { type: 'client'; kind: 'page' | 'pet'; visible: boolean };

/** Who shows the next notification: the Mac app, a browser page, macOS for LazyWhale (osascript), or nobody: the app is open and macOS does not allow it. */
export type NoteVia = 'app' | 'page' | 'macos' | 'blocked';
export interface NoteStatus { on: boolean; via: NoteVia }

/** The settings page's test notification: where it went and, for a page, whether it was shown (null: no answer). */
export interface NoteTest { via: NoteVia | 'off'; shown: boolean | null; error?: string }

/** Server → browser events on /ws. */
/** Why the server is about to stop. */
export type Leaving = 'update' | 'restart' | 'quit';
export type ServerEvent =
  | { type: 'snapshot'; data: Snapshot }
  | { type: 'tasks'; data: TaskSummary[] }
  | { type: 'queue'; data: QueueItem[] }
  | { type: 'actions'; data: ActionItem[] }
  | { type: 'sessions'; data: SessionSummary[] }
  | { type: 'status'; data: Status }
  | { type: 'dispatch'; data: DispatchEntry[] }
  | { type: 'orphans'; data: Orphan[] }
  | { type: 'signals'; data: Signal[] }
  | { type: 'conversations'; data: Record<string, Conversation> }
  | { type: 'watch'; data: WatchHealth[] }
  | { type: 'settings'; data: Settings }
  | { type: 'memory'; data: null }
  | { type: 'daily-status' }
  /** What a plugin shows changed (ctx.changed()): its page reads it again. */
  | { type: 'plugin'; id: string }
  | { type: 'accounts' }
  | { type: 'task-events'; data: { task: string } }
  /** Its conversation is in another file now: ask for it again. */
  | { type: 'session-messages'; id: string }
  | { type: 'session-message'; data: SessionMessage }
  | { type: 'session-activity'; data: SessionActivity[] }
  /** The server stops now and comes back: the page says why (app/server/src/core/leaving.ts). */
  | { type: 'leaving'; why: Leaving }
  /** Sent to one page only: the one that shows desktop notifications. */
  | { type: 'notify'; data: DesktopNote };

/*
 * The daily status (app/server/src/dailyStatus.ts): one file per local day, dataDir/agents/daily-status/<date>.json. The
 * file is the record; its shape is versioned (`schema` + `version`), and a reader upgrades older versions and skips
 * newer ones it does not know. Add fields as optional and skip values you do not know (a new section, owner or link
 * kind); bump `version` only for a change an old reader would misread.
 * - A finished day (complete) lists what got done: items in section `done`.
 * - Today (not complete) lists what is open now: items in section `open`, each with whose move it is (`owner`).
 */
export const DAILY_STATUS_SCHEMA = 'lazywhale.daily-status';
export const DAILY_STATUS_VERSION = 1;
export type DailySection = 'done' | 'open';
export const DAILY_SECTIONS: readonly DailySection[] = ['done', 'open'];
/** Whose move an open item is: yours, a Claude session's, or someone else's (a reviewer, a reply, a land). */
export type DailyOwner = 'you' | 'claude' | 'others';
export const DAILY_OWNERS: readonly DailyOwner[] = ['you', 'claude', 'others'];
/** pr: a GitHub pull request; ticket: a Jira issue; slack: a Slack message; doc: Confluence or Google Docs; page: a claude.ai page. */
export type DailyLinkKind = 'pr' | 'ticket' | 'slack' | 'doc' | 'page' | 'link';
export interface DailyLink { kind: DailyLinkKind; label: string; url: string }
export interface DailyItem {
  section: DailySection;
  /** For an open item: whose move it is. */
  owner?: DailyOwner;
  /** The LazyWhale task it belongs to (M-n), or null. */
  task: string | null;
  title: string;
  text: string;
  /** Only links found in LazyWhale's own records; the label comes from the URL. Tickets first, then Slack, then PRs, then the rest. */
  links: DailyLink[];
  /** The item's main ticket (from its links or its task's source), e.g. "INC-2024". */
  ticket?: string | null;
  /** The area it is grouped under (config `status.areas` id, from the ticket's Jira project), or "other". */
  area?: string;
  /** The ticket's Jira priority name ("Highest", "High", …), when it could be read. */
  priority?: string | null;
}
/**
 * The rank of a Jira priority name, 1 = most urgent; 50 when unknown. Covers the standard names (Highest … Lowest,
 * Blocker … Trivial) and "P" names (P0 = 1, P1 = 2, P1.5 = 2.5, P2 = 3, …).
 */
export function priorityRank(name: string | null | undefined): number {
  const n = (name ?? '').trim().toLowerCase();
  const words: Record<string, number> = { blocker: 1, highest: 1, critical: 1, high: 2, major: 2, medium: 3, low: 4, minor: 4, lowest: 5, trivial: 5 };
  if (n in words) return words[n]!;
  const m = /^p(\d+(?:\.\d+)?)$/.exec(n);
  return m ? 1 + Number(m[1]) : 50;
}
/** Urgent enough to show on the item: Highest, High, Blocker, Critical, P0, P1, P1.5. */
export const urgentPriority = (name: string | null | undefined) => priorityRank(name) <= 2.5;
/** An area items are grouped under, highest priority first (config `status.areas`, then Other). */
export interface DailyArea { id: string; label: string }
export interface DailyStatusDay {
  schema: typeof DAILY_STATUS_SCHEMA;
  version: number;
  /** The local day it covers, YYYY-MM-DD (midnight to midnight). */
  date: string;
  /** The time zone the day was cut in (this Mac's). */
  tz: string;
  from: string;
  to: string;
  /** true: the day is over and this is what got done; false: today, what is open now. */
  complete: boolean;
  /** first: the very first one; schedule: the morning run or opening the tab; you: written on request. */
  by: 'first' | 'schedule' | 'you';
  generatedAt: string;
  model: string | null;
  /** How many records (events, tasks opened and closed, open tasks) it was written from. */
  records: number;
  headline: string;
  items: DailyItem[];
}
/** A day in the calendar: enough to mark it, without its items. */
export interface DailyStatusIndexDay { date: string; complete: boolean; records: number; headline: string; done: number; open: number }
export interface DailyStatusView {
  enabled: boolean;
  hour: number;
  /** The date being written now, or null. */
  writing: string | null;
  /** Today, this Mac's local date. */
  today: string;
  days: DailyStatusDay[];
  /** Pass as `before` for the next (older) page; null at the oldest. */
  next: string | null;
  /** The areas in priority order, Other last. */
  areas: DailyArea[];
}

/*
 * UI styles (app/server/src/themes.ts, docs/THEMES.md): a folder with theme.json (tokens for light and dark, terminal
 * colors) and an optional theme.css. Built-in ones live in the repo's themes/; your own in dataDir/themes.
 */
export const UI_THEME_SCHEMA = 'lazywhale.ui-theme';
/** The terminal's colors in xterm's names (background, foreground, cursor, black … brightWhite). */
export type TermPalette = Record<string, string>;
export interface UiThemeInfo {
  id: string;
  name: string;
  description: string;
  /** built-in: in the repo's themes/ folder; yours: in your themes folder. */
  source: 'built-in' | 'yours';
  extends: string | null;
  /** A few resolved colors for the Settings preview card. */
  preview: { light: Record<string, string>; dark: Record<string, string> };
  terminal: { light: TermPalette; dark: TermPalette; minimumContrastRatio: number };
  /** Why it cannot be used, when it cannot (a bad theme.json); it is then not offered. */
  problem: string | null;
}
export interface UiThemesView { current: string; dir: string; themes: UiThemeInfo[] }

/** One call the gate's two classifiers answered differently (app/server/src/core/gateShadow.ts). Never the text it sends. */
export interface GateShadowDiff {
  at: string;
  tool: string;
  task: string | null;
  /** A difference the adapters make on purpose (an unknown connector write now held). */
  expected: boolean;
  legacy: { answer: string; target: string | null; adapter?: string | null };
  adapters: { answer: string; target: string | null; adapter: string | null };
  /**
   * For a held call, the other parts that differ (adapter, payload, command): they change what the card shows and the
   * fingerprint an earlier approval is matched by. Names only, never the text.
   */
  fields?: ('target' | 'adapter' | 'payload' | 'command')[];
}
/** The gate's shadow comparison: since when, how many calls, how many answered differently, the last differences. */
export interface GateShadow {
  since: string;
  compared: number;
  same: number;
  /** Unexpected differences: the switch waits for two days with none. */
  diffs: number;
  expected: number;
  last: GateShadowDiff[];
  /** Which classifier decides now (config gate.classifier); the other one answers beside it. Set by GET /api/gate/shadow. */
  classifier?: 'legacy' | 'adapters';
}

/**
 * Text pasted into a terminal or a Claude session, without its control characters (tab and new line kept). A message
 * from Slack, Jira or a mail, or text copied from a web page, could otherwise carry the end-of-paste marker (ESC [201~)
 * and turn what follows into keystrokes: Enter, Esc, a `!command` (docs/SECURITY-UPGRADE.md S10).
 */
export const pasteSafe = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

/** The largest copy a terminal takes from a program (base64 characters, about 768 KB of text). */
const OSC52_MAX = 1 << 20;
/**
 * The text a program in a terminal asks to put on the clipboard with OSC 52, given the part xterm hands its OSC 52
 * handler: `<where>;<base64>` (tmux sends `;<base64>`). Null for a request to read the clipboard (`?`; a terminal must
 * never answer it), an empty one (it would clear the clipboard), and anything that is not UTF-8 in base64 or is over
 * OSC52_MAX. Control characters are dropped as in pasteSafe, so a copy cannot carry keystrokes into the next paste.
 */
export function osc52Text(data: string): string | null {
  const b64 = data.slice(data.indexOf(';') + 1);
  if (!data.includes(';') || !b64 || b64.length > OSC52_MAX || b64.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return pasteSafe(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) || null;
  } catch {
    return null;
  }
}

/**
 * What the auto rules say about one call, kept on its action. `rule`: the rule that covers this kind of call (null:
 * none can). `would`: its conditions hold on this call. `on`: the rule's switch, now. `why`: one line for the card.
 */
export interface AutoHint { rule: string | null; title: string | null; would: boolean; on: boolean; why: string }
/** One row of the Auto rules page: the switch, what ran on it, and what it would have let through beside what you decided. */
export interface AutoRuleView {
  id: string; title: string; covers: string; on: boolean; defaultOn: boolean; templates: string[];
  /** Judged here from the call (a rule that is off still answers); false for a row that switches something built elsewhere. */
  judged: boolean;
  /** Went out on this rule in the window. */
  ran: number; ranTasks: number;
  /** Waited for you although the rule's conditions held: how many, in how many tasks, how many you approved, how many still wait, and the hours those approvals waited. */
  would: number; wouldTasks: number; approved: number; waiting: number; waitHours: number;
  /** Those you rejected or answered with another option: where the rule and you differ. */
  differs: number; differ: { id: string; task: string | null; summary: string; at: string; reason: string }[];
  /** Off, covered enough different tasks, never differed from you and nothing it covered was undone: it could be turned on. */
  ready: boolean;
  /** What went out on it lately, newest first; `bad`: what became of it afterwards, when that was not good. */
  recent: { id: string; task: string | null; summary: string; at: string; bad: string | null }[];
  /** How many of the writes it let through, or would have, were undone afterwards or marked by you. */
  bad: number;
  /** LazyWhale turned it off itself, and why; gone once you turn it on again. */
  narrowed: AutoNarrowed | null;
}
/** Why LazyWhale turned a rule off: `mark`: you said a write should not have gone out alone; `outcome`: a write was undone afterwards. */
export interface AutoNarrowed { at: string; action: string; why: string; how: 'mark' | 'outcome' }
/** The daily look (app/server/src/outcomes.ts): a few of the writes that went out alone, for a look after the fact. */
export interface AutoLook { day: string; items: { id: string; task: string | null; summary: string; rule: string | null; ruleTitle: string | null; at: string; bad: string | null }[] }
export interface AutoRulesView { days: number; rules: AutoRuleView[]; on: number; total: number; canRestore: boolean; readyTasks: number }

/** What is to happen with a request about LazyWhale itself: changed on this Mac, asked of its developers on GitHub, or both. */
export const FEEDBACK_HOW = ['local', 'official', 'both'] as const;
export type FeedbackHow = (typeof FEEDBACK_HOW)[number];
/** The tag of the one task that works on LazyWhale itself (app/server/src/feedback.ts). */
export const DEV_TAG = 'lazywhale-dev';
