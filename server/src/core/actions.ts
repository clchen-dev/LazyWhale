import type { Level } from '@ws/shared';

/*
 * The action classes: one registry for every kind of outward write the gate knows.
 *
 * A class is neutral: it names what the action does (post in a chat, comment on a ticket, review a change, land a
 * build), never the system that does it. The system is the action's `adapter` (slack, jira, github, …), stored beside
 * the class. The gate decides on the class: its ceiling (the highest level it may ever earn), whether it is refused
 * outright, and whether the gate can ever see it as a call. Everything else that cares about a class (the cards, the
 * follow-ups on a PR, the Slack freshness check, memory notes) asks this file instead of spelling class names.
 *
 * LEGACY maps the names LazyWhale used before the classes were neutral (slack.post, gh.pr.review, dapp.land, …) to the
 * neutral class and its adapter. Migration 2 rewrites the stored rows with it; `neutral()` also reads an old name
 * that still arrives (a session started before the update proposes with its old tool schema; a memory note names
 * an old class in its frontmatter).
 */

export type ActionGroup = 'chat' | 'mail' | 'ticket' | 'doc' | 'code' | 'ci' | 'files' | 'api' | 'policy' | 'other';

export interface ActionClassDef {
  group: ActionGroup;
  /** The highest level the class can earn (L0 always waits for you; L3 may run at once once earned and live). */
  ceiling: Level;
  /** Refused outright, with this reason (zh, en): the gate never holds it as a card. */
  refuse?: [string, string];
  /** The gate can never see it as a tool call (a click in a browser): a proposal of it becomes the card itself. */
  unseen?: boolean;
  /** Its payload is text a person reads (a message, a comment, a review body): the card renders it. */
  text?: boolean;
  /** A session may name it in propose_action. */
  proposable?: boolean;
  /** What it does, for a person: shown on Settings → Gate and in the brief LazyWhale writes for a card. */
  label: string;
}

export const ACTIONS = {
  'chat.post': { group: 'chat', ceiling: 'L1', text: true, proposable: true, label: 'a message in a channel or thread' },
  'chat.dm': { group: 'chat', ceiling: 'L2', text: true, proposable: true, label: 'a direct message' },
  'chat.react': { group: 'chat', ceiling: 'L2', proposable: true, label: 'an emoji reaction' },
  'chat.canvas': { group: 'chat', ceiling: 'L1', text: true, label: 'a canvas in a chat' },
  'mail.send': { group: 'mail', ceiling: 'L1', text: true, proposable: true, label: 'send, reply to or forward an email' },
  'mail.draft': { group: 'mail', ceiling: 'L2', text: true, proposable: true, label: 'an email draft' },
  'mail.modify': { group: 'mail', ceiling: 'L2', proposable: true, label: 'labels, trash or spam marks on mail' },
  'ticket.comment': { group: 'ticket', ceiling: 'L2', text: true, proposable: true, label: 'a ticket comment' },
  'ticket.transition': { group: 'ticket', ceiling: 'L3', proposable: true, label: "a ticket's status change" },
  'ticket.edit': { group: 'ticket', ceiling: 'L2', proposable: true, label: "a ticket's fields" },
  'ticket.create': { group: 'ticket', ceiling: 'L1', text: true, proposable: true, label: 'a new ticket' },
  'ticket.link': { group: 'ticket', ceiling: 'L2', proposable: true, label: 'a link between tickets' },
  'ticket.worklog': { group: 'ticket', ceiling: 'L2', proposable: true, label: 'time logged on a ticket' },
  'ticket.api': { group: 'ticket', ceiling: 'L1', label: "a write through the ticket system's API" },
  'doc.write': { group: 'doc', ceiling: 'L1', text: true, proposable: true, label: 'a page or a comment on a page' },
  'code.comment': { group: 'code', ceiling: 'L1', text: true, proposable: true, label: 'a comment on a pull request' },
  'code.review': { group: 'code', ceiling: 'L1', text: true, proposable: true, label: 'a review on a pull request' },
  'code.approve': { group: 'code', ceiling: 'L0', text: true, proposable: true, label: "an approval of someone's pull request" },
  'code.open': { group: 'code', ceiling: 'L2', text: true, proposable: true, label: 'a new pull request' },
  'code.edit': { group: 'code', ceiling: 'L3', text: true, proposable: true, label: "a pull request's title, body, state or reviewers" },
  'code.issue': { group: 'code', ceiling: 'L1', text: true, proposable: true, label: 'an issue write' },
  'code.api': { group: 'code', ceiling: 'L1', proposable: true, label: "a write through the code host's API" },
  'code.push': { group: 'code', ceiling: 'L3', proposable: true, label: 'a push' },
  'code.push.force': { group: 'code', ceiling: 'L1', proposable: true, label: 'a force push' },
  'code.push.own': { group: 'code', ceiling: 'L3', label: 'a push to your own branch (gate.ownBranches), no card' },
  'code.merge': { group: 'code', ceiling: 'L0', refuse: ['LazyWhale 硬性规则：任何情况下都不合并 PR。', 'LazyWhale hard rule: never merge a PR.'], label: 'a merge' },
  'code.implicit': { group: 'code', ceiling: 'L0', label: 'a push or gh write that does not name its target (refused: no card)' },
  'code.batch': { group: 'code', ceiling: 'L0', label: 'several pull requests in one command (refused: one at a time)' },
  'ci.land': { group: 'ci', ceiling: 'L1', unseen: true, proposable: true, label: 'a land or deploy job' },
  'ci.retry': { group: 'ci', ceiling: 'L3', unseen: true, proposable: true, label: 'a retry of a failed job' },
  // A Claude artifact page of your own, published or updated through Claude Code's artifacts connector: no card
  // unless gate.artifacts says so (gate.ts artifactPublish).
  'page.publish': { group: 'doc', ceiling: 'L3', label: 'a Claude artifact page published or updated (gate.artifacts), no card' },
  'files.write': { group: 'files', ceiling: 'L1', label: 'a shared file created, changed, shared or deleted' },
  'api.write': { group: 'api', ceiling: 'L1', label: "a write to a web service's API" },
  // A tool the user added on the Connections page (core/addedTools.ts): held each time unless they released that tool.
  'tool.call': { group: 'api', ceiling: 'L0', label: 'a tool you added on the Connections page' },
  'unknown.write': { group: 'api', ceiling: 'L1', label: 'a connector tool that looks like a write and no adapter knows' },
  'infra.cluster': { group: 'policy', ceiling: 'L0', refuse: ['LazyWhale 硬性规则：不操作 k8s。', 'LazyWhale hard rule: do not touch k8s.'], label: 'a cluster command' },
  'shell.rmroot': { group: 'policy', ceiling: 'L0', refuse: ['LazyWhale 硬性规则：不删除根目录或个人目录。', 'LazyWhale hard rule: do not delete the root or home directory.'], label: 'deleting the root or home folder' },
  secret: { group: 'policy', ceiling: 'L0', label: 'a secret in a file, a commit or a message (refused)' },
  'system.self': { group: 'policy', ceiling: 'L0', label: "a session writing to LazyWhale's own API (refused)" },
  'system.hooks': { group: 'policy', ceiling: 'L0', label: "a session changing LazyWhale's gate hook or turning Claude Code's hooks off (refused)" },
  'system.config': { group: 'policy', ceiling: 'L1', label: "a change to LazyWhale's own settings files (lazywhale.json, plugins/)" },
  // The local stack's CLI refuses to touch a stack another ticket holds; --force overrides that and breaks their run.
  'stack.force': { group: 'policy', ceiling: 'L1', label: 'a shared tool forced past its lock (--force; the programs in gate.forceHeld)' },
  'agent.nested': { group: 'policy', ceiling: 'L1', label: 'a nested Claude or Codex run, whose own tool calls the gate cannot see' },
  'code.commit': { group: 'code', ceiling: 'L1', label: 'a commit the secret check could not read' },
  other: { group: 'other', ceiling: 'L1', unseen: true, proposable: true, label: 'anything else' },
} as const satisfies Record<string, ActionClassDef>;

export type ActionClass = keyof typeof ACTIONS;

/** The names before the classes were neutral, and the system each one meant. Every stored old name is here. */
export const LEGACY: Record<string, { cls: ActionClass; adapter: string | null }> = {
  'moss.self': { cls: 'system.self', adapter: null },
  'moss.hooks': { cls: 'system.hooks', adapter: null },
  'moss.config': { cls: 'system.config', adapter: null },
  'slack.post': { cls: 'chat.post', adapter: 'slack' },
  'slack.dm': { cls: 'chat.dm', adapter: 'slack' },
  'slack.react': { cls: 'chat.react', adapter: 'slack' },
  'slack.canvas': { cls: 'chat.canvas', adapter: 'slack' },
  'jira.comment': { cls: 'ticket.comment', adapter: 'jira' },
  'jira.transition': { cls: 'ticket.transition', adapter: 'jira' },
  'jira.edit': { cls: 'ticket.edit', adapter: 'jira' },
  'jira.create': { cls: 'ticket.create', adapter: 'jira' },
  'jira.link': { cls: 'ticket.link', adapter: 'jira' },
  'jira.worklog': { cls: 'ticket.worklog', adapter: 'jira' },
  'jira.api': { cls: 'ticket.api', adapter: 'jira' },
  'confluence.write': { cls: 'doc.write', adapter: 'confluence' },
  'gh.pr.comment': { cls: 'code.comment', adapter: 'github' },
  'gh.pr.review': { cls: 'code.review', adapter: 'github' },
  'gh.pr.approve': { cls: 'code.approve', adapter: 'github' },
  'gh.pr.create': { cls: 'code.open', adapter: 'github' },
  'gh.pr.edit': { cls: 'code.edit', adapter: 'github' },
  'gh.pr.merge': { cls: 'code.merge', adapter: 'github' },
  'gh.issue': { cls: 'code.issue', adapter: 'github' },
  'gh.api.write': { cls: 'code.api', adapter: 'github' },
  'gh.batch': { cls: 'code.batch', adapter: 'github' },
  'git.push': { cls: 'code.push', adapter: 'git' },
  'git.push.force': { cls: 'code.push.force', adapter: 'git' },
  'git.push.own': { cls: 'code.push.own', adapter: 'git' },
  'dapp.land': { cls: 'ci.land', adapter: 'dapp' },
  'dapp.retry': { cls: 'ci.retry', adapter: 'dapp' },
  'mail.send': { cls: 'mail.send', adapter: 'gmail' },
  'mail.draft': { cls: 'mail.draft', adapter: 'gmail' },
  'mail.modify': { cls: 'mail.modify', adapter: 'gmail' },
  'gdrive.write': { cls: 'files.write', adapter: 'gdrive' },
  'grafana.write': { cls: 'api.write', adapter: 'grafana' },
  'mcp.write': { cls: 'unknown.write', adapter: null },
  kubectl: { cls: 'infra.cluster', adapter: null },
  'rm.root': { cls: 'shell.rmroot', adapter: null },
};

export const isClass = (c: string): c is ActionClass => Object.hasOwn(ACTIONS, c);

/** The neutral class for a name, new or old, and the adapter an old name implies. Null for a name nobody knows. */
export function neutral(name: string): { cls: ActionClass; adapter: string | null } | null {
  // An old name first: mail.send was already a neutral name, but every old one meant Gmail.
  if (Object.hasOwn(LEGACY, name)) return LEGACY[name]!;
  return isClass(name) ? { cls: name, adapter: null } : null;
}
/** The neutral class for a name (new or old); an unknown name falls back to `other`, which always waits for you. */
export const classOf = (name: string | null | undefined): ActionClass => (name ? neutral(name)?.cls ?? 'other' : 'other');

const def = (c: string): ActionClassDef => ACTIONS[classOf(c)];
export const ceilingOf = (c: string): Level => def(c).ceiling;
export const isUnseen = (c: string) => !!def(c).unseen;
export const isText = (c: string) => !!def(c).text;
export const refusal = (c: string) => def(c).refuse ?? null;

/** The classes that act on one pull request: what follow-ups, digests and links of a PR look at. */
export const PR_CLASSES: ActionClass[] = ['code.comment', 'code.review', 'code.approve', 'code.open', 'code.edit'];
/** A verdict on someone's change: a review or an approval. */
export const REVIEW_CLASSES: ActionClass[] = ['code.review', 'code.approve'];
/** What a session may name in propose_action. */
export const PROPOSABLE = (Object.keys(ACTIONS) as ActionClass[]).filter((c) => (ACTIONS[c] as ActionClassDef).proposable);
/** `'a', 'b'` for an SQL IN list: class names are fixed identifiers from this file, never user input. */
export const sqlList = (cs: readonly string[]) => cs.map((c) => `'${c.replace(/'/g, '')}'`).join(', ');
