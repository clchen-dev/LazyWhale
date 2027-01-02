import { RELEASE_LINE } from '@ws/shared';
import { isLimited } from './core/outside.ts';
import type { Text } from '@lazywhale/language';
import type { AutoHint, AutoNarrowed, AutoRuleView, AutoRulesView } from '@ws/shared';
import { db, kv } from './db.ts';
import { changed } from './bus.ts';
import { config } from './config.ts';
import { tr, pick } from './i18n.ts';
import { every } from './languages.ts';
import { current } from './catalogLive.ts';
import { CUSTOM, resolve } from './catalog.ts';
import { ownGoal, ticketsIn } from './core/board.ts';
import { run } from './sh.ts';

/*
 * Auto rules: every case in which an outward write goes out with no card is one row of
 * one table, with its own switch. There is no master switch and nothing is earned by a count of approvals: a rule
 * lets a call through when its switch is on and code can check each of its conditions on that call.
 *
 * A rule that is off still answers for every call it would have covered. The answer is kept on the card
 * (actions.auto_rule, auto_would, auto_why), so the card can say what the rule would have done and the Auto rules
 * page can set those answers beside what you decided.
 *
 * Two kinds of row:
 *  - a rule that switches something built elsewhere (a plugin's grants, a port that follows its source,
 *    artifact pages): `grants` names the gate grants it stands for;
 *  - a rule judged here (`evaluate`): a mechanical step on the task's own things, or a step you approved before.
 */

interface RuleDef {
  id: string; title: Text; covers: Text; defaultOn: boolean;
  /** The gate grants (gate.ts addGrant, holdSystem's `grant`) this row switches. */
  grants?: string[];
  /** The task templates it applies to; none: every task. */
  templates?: string[];
  /** What the setting from before this table says, when it was set. */
  legacy?: () => boolean | undefined;
}

const OWN_TASKS = ['own-fix', 'ai-developer', 'port-land'];
/** The one broad row (user, 2026-12-31): GitHub work and shell calls to outside APIs go out with no card. See `pilot` below. */
export const AUTOPILOT = 'autopilot';
export const RULES: RuleDef[] = [
  { id: AUTOPILOT, title: every('common.autopilot'), defaultOn: false,
    covers: every('autoRules.forDevelopmentPushesTo') },
  { id: 'follow.port', title: every('autoRules.aPortFollowsIts'), defaultOn: true, legacy: () => config.gate.followPorts,
    covers: every('autoRules.whenYouApproveA') },
  { id: 'page.publish', title: every('autoRules.artifactPages'), defaultOn: true, legacy: () => config.gate.artifacts === 'auto',
    covers: every('autoRules.publishingOrUpdatingAn') },
  { id: 'own.push', title: every('autoRules.pushToTheTasks'), defaultOn: false, templates: OWN_TASKS,
    covers: every('autoRules.onePlainPushTo') },
  { id: 'own.pr.housekeeping', title: every('autoRules.housekeepingOnYourOwn'), defaultOn: false, templates: OWN_TASKS,
    covers: every('autoRules.settingReviewersOnA') },
  { id: 'own.ticket.move', title: every('autoRules.moveTheTasksOwn'), defaultOn: false, templates: OWN_TASKS,
    covers: every('autoRules.theTicketIsIn') },
  { id: 'ticket.link', title: every('verb.ticket_link'), defaultOn: false,
    covers: every('autoRules.bothTicketsAreIn') },
  { id: 'redo.step', title: every('autoRules.redoOfAMechanical'), defaultOn: false,
    covers: every('autoRules.theVeryCallYou') },
  { id: 'plan.items', title: every('autoRules.itemsOfAnApproved'), defaultOn: false,
    covers: every('autoRules.aSetOfCalls') },
];
const BY_ID = new Map(RULES.map((r) => [r.id, r]));
const BY_GRANT = new Map(RULES.flatMap((r) => (r.grants ?? []).map((g) => [g, r.id] as const)));
/** A plugin's own row, for the grants it adds to the gate. */
export function addRuleRow(r: RuleDef): void {
  if (BY_ID.has(r.id)) throw new Error(`auto rule ${r.id} is listed twice`);
  RULES.push(r); BY_ID.set(r.id, r);
  for (const g of r.grants ?? []) BY_GRANT.set(g, r.id);
}
// ---------- the switches ----------

const KEY = 'auto.rules';
interface Stored { on: Record<string, boolean>; saved?: Record<string, boolean> | null }
const stored = (): Stored => kv.get<Stored>(KEY) ?? { on: {} };

/** Is this rule switched on: your switch on the page, else `gate.rules` in the config, else the setting it replaces, else its default. */
export function ruleOn(id: string): boolean {
  const def = BY_ID.get(id);
  if (!def) return false;
  return stored().on[id] ?? config.gate.rules[id] ?? def.legacy?.() ?? def.defaultOn;
}
/** The rule a gate grant belongs to; null for a grant no row stands for (it lets nothing through). */
export const ruleOfGrant = (grant: string): string | null => BY_GRANT.get(grant) ?? null;
/** May a write on this grant go out: only when a rule stands for it and is on. */
export const grantOn = (grant: string): boolean => { const r = ruleOfGrant(grant); return r !== null && ruleOn(r); };
export const ruleTitle = (id: string): string => { const d = BY_ID.get(id); return d ? pick(d.title) : id; };

export function setRule(id: string, on: boolean): { ok: boolean; error?: string } {
  if (!BY_ID.has(id)) return { ok: false, error: tr('autoRules.noSuchRule') };
  const s = stored();
  kv.set(KEY, { on: { ...s.on, [id]: on }, saved: null });
  // Turned on again by you: what LazyWhale turned it off for is settled.
  if (on && narrowedOf()[id]) { const n = { ...narrowedOf() }; delete n[id]; kv.set(NARROWED, n); }
  for (const k of ['status', 'actions', 'queue'] as const) changed(k);
  return { ok: true };
}

// A rule LazyWhale turned off itself (outcomes.ts): something it let through was undone afterwards, or you marked a write
// as one that should not have gone out alone. Slow to widen, quick to narrow: turning it on again is your click.
const NARROWED = 'auto.narrowed';
export const narrowedOf = (): Record<string, AutoNarrowed> => kv.get<Record<string, AutoNarrowed>>(NARROWED) ?? {};
/** Turns a rule off for a reason and keeps the reason. Returns whether it was on. */
export function narrow(id: string, n: AutoNarrowed): boolean {
  if (!BY_ID.has(id)) return false;
  const was = ruleOn(id);
  if (was) setRule(id, false);
  kv.set(NARROWED, { ...narrowedOf(), [id]: n });
  for (const k of ['status', 'actions', 'queue'] as const) changed(k);
  return was;
}
/** The rule a write went out on, from its row: the rule itself, the rule of a plugin's grant, a port that followed, an artifact page. */
export function ruleOfRow(r: { granted: string | null; follows: string | null; class: string }): string | null {
  if (r.granted) return BY_ID.has(r.granted) ? r.granted : ruleOfGrant(r.granted);
  return r.follows ? 'follow.port' : r.class === 'page.publish' ? 'page.publish' : null;
}
/** The status a ticket's transition leads to, as Jira last said for that ticket. */
export const movedTo = (ticket: string, id: string): string | null => moves()[moveKey(ticket, id)] ?? null;
/** "All off": every switch off at once, remembering the switches as they were so one click puts them back. An act, not a state. */
export function allOff(): { ok: boolean } {
  const s = stored();
  // Pressed again while everything is off already: what was remembered the first time stays.
  kv.set(KEY, { on: Object.fromEntries(RULES.map((r) => [r.id, false])), saved: s.saved ?? s.on });
  for (const k of ['status', 'actions', 'queue'] as const) changed(k);
  return { ok: true };
}
/** Puts back the switches you had flipped before "All off", and nothing else: a rule you never touched follows the config and its default again. */
export function restore(): { ok: boolean; error?: string } {
  const s = stored();
  if (!s.saved) return { ok: false, error: tr('autoRules.nothingToRestore') };
  kv.set(KEY, { on: s.saved, saved: null });
  for (const k of ['status', 'actions', 'queue'] as const) changed(k);
  return { ok: true };
}
export const autoCount = (): { on: number; total: number; narrowed: number; pilot: boolean } => ({ pilot: ruleOn(AUTOPILOT), on: RULES.filter((r) => ruleOn(r.id)).length, total: RULES.length, narrowed: Object.keys(narrowedOf()).filter((id) => BY_ID.has(id) && !ruleOn(id)).length });

// ---------- what a rule says about one call ----------

/** What is known of a call, live or read back from its row. */
export interface CallFacts {
  task: string | null; tool: string; cls: string; target: string | null; payload: string | null; command: string | null; fingerprint: string;
  /** A connector call's whole input as canonical JSON (gate.ts callInput): every field, not only what the card shows. */
  callInput?: string | null;
  /** The call's own input and the folder it runs in: only while the call is being made. */
  input?: Record<string, unknown>; cwd?: string | null;
  /** The session put a question to you with this call (propose_action's choice): the broad row leaves it to you. */
  asks?: boolean;
  /** Rows before this one only (a row read back). */
  before?: number;
}
/** `rule`: the rule that covers this kind of call, if any. `would`: its conditions hold, so it runs when the rule is on. `why`: one line for the card. */
export interface AutoAnswer { rule: string | null; would: boolean; why: string }

const no = (rule: string | null, why: string): AutoAnswer => ({ rule, would: false, why });
const yes = (rule: string, why: string): AutoAnswer => ({ rule, would: true, why });

/** A new status that says something on your behalf: never moved to by a rule. */
export const ATTESTS = /verif|releas|done|clos|resolv|complet|won'?t|cancel|reject|approv|accept|fixed|merg|land|deploy|pass|duplicat|invalid|declin|sign/i;
/** A trunk, or a release line with no ticket key in its name (a release line, with whatever suffixes). */
const isLine = (branch: string) => /^(master|main|HEAD)$/.test(branch) || (RELEASE_LINE.test(branch) && !/[A-Z][A-Z0-9]+-\d+/.test(branch));

interface TaskFacts { template: string | null; tickets: Set<string> }
function taskFacts(task: string | null): TaskFacts {
  const t = task ? db.prepare('SELECT title, goal, template, source_key, source_url FROM tasks WHERE id = ?').get(task) as { title: string; goal: string | null; template: string | null; source_key: string | null; source_url: string | null } | undefined : undefined;
  if (!t) return { template: null, tickets: new Set() };
  // The task's own goal: its title, goal and sources, never the other conversations LazyWhale read around its messages.
  return { template: t.template, tickets: ticketsIn([t.title, ownGoal(t.goal ?? ''), t.source_key ?? '', t.source_url ?? ''].join('\n')) };
}
const holdsTicket = (name: string, tickets: Set<string>) => [...tickets].find((k) => new RegExp(`(^|[^A-Za-z0-9])${k}([^0-9]|$)`).test(name)) ?? null;
const applies = (rule: string, template: string | null) => { const t = BY_ID.get(rule)?.templates; return !t || (template !== null && t.includes(template)); };
const notHere = (rule: string, template: string | null) => no(rule, tr('autoRules.thisRuleIsNot', { template, hasTemplate: template != null }));

/** Stand-in points for tests: what is read from GitHub and Jira. */
export const outside = {
  pr: async (repo: string, pr: string): Promise<{ author: string; head: string } | null> => {
    const r = await run('gh', ['pr', 'view', pr, '-R', repo, '--json', 'author,headRefName'], { timeoutMs: 6000 }).catch(() => null);
    if (!r || r.code !== 0) return null;
    try { const j = JSON.parse(r.stdout) as { author?: { login?: string }; headRefName?: string }; return j.author?.login && j.headRefName ? { author: j.author.login, head: j.headRefName } : null; } catch { return null; }
  },
  /** Where a push to this remote really goes from this folder (its push URL, which may differ from the URL it is fetched from), as owner/repo. */
  pushSlug: async (dir: string, remote: string): Promise<string | null> => {
    const r = await run('git', ['-C', dir, 'remote', 'get-url', '--push', '--all', remote], { timeoutMs: 3000 }).catch(() => null);
    // Several push addresses: one push goes to each of them, so it is not the plain push to one repository a rule knows.
    const urls = r && r.code === 0 ? [...new Set(r.stdout.trim().split('\n'))] : [];
    return urls.length === 1 ? /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(urls[0]!)?.[1] ?? null : null;
  },
  transitions: async (ticket: string): Promise<{ id: string; to: string }[] | null> => {
    const jira = await import('./signals/jira.ts');
    if (await jira.via() !== 'api') return null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try { return ((await jira.api<{ transitions?: { id: string; to?: { name?: string } }[] }>(`/rest/api/3/issue/${ticket}/transitions`, undefined, ctl.signal)).transitions ?? []).map((t) => ({ id: String(t.id), to: t.to?.name ?? '' })); } catch { return null; } finally { clearTimeout(timer); }
  },
};

// What a live read found for a ticket is kept, so that ticket's rows can be judged when read back later. Per ticket:
// a transition id belongs to a workflow, and the issue types of one project may use different workflows. A call
// being made always asks Jira.
const MOVES = 'auto.jiraMoves';
const moves = () => kv.get<Record<string, string>>(MOVES) ?? {};
const moveKey = (ticket: string, id: string) => `${ticket}:${id}`;

const stable = (o: unknown): string => JSON.stringify(o, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : v));

const PLAIN = /^[\w./~@+-]+$/;
/**
 * One plain push, word for word: `git push [-u|-q] <remote> <src>[:<dst>]`, optionally after `cd <dir> &&`. No other
 * flag, no `-c` (it can point the remote elsewhere), no `-C`, no `+` or delete refspec, nothing glued on. The same
 * shape gate.ts ownBranchPush takes.
 */
export function plainPush(command: string | null): { dir: string | null; remote: string; dst: string } | null {
  if (!command || /\n/.test(command.trim())) return null;
  const m = /^\s*(?:cd\s+(\S+)\s+&&\s+)?git\s+push((?:\s+\S+)*)\s*$/.exec(command);
  if (!m || (m[1] !== undefined && !PLAIN.test(m[1]))) return null;
  const words = m[2]!.trim().split(/\s+/).filter(Boolean);
  if (words.some((w) => !/^[\w./~@:-]+$/.test(w))) return null;
  if (words.some((w) => w.startsWith('-') && !['-u', '--set-upstream', '-q', '--quiet'].includes(w))) return null;
  const args = words.filter((w) => !w.startsWith('-'));
  if (args.length !== 2) return null;
  const spec = args[1]!;
  if (spec.startsWith(':') || (spec.match(/:/g)?.length ?? 0) > 1) return null;
  return { dir: m[1] ?? null, remote: args[0]!, dst: (spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec).replace(/^refs\/heads\//, '') };
}

/** The fields a connector call may carry for a rule to cover it: any other field (a comment, a resolution) is not what the rule knows. */
const ONLY: Record<string, string[]> = { 'jira.transition': ['cloudId', 'issueIdOrKey', 'transition', 'transition.id'], 'jira.link': ['cloudId', 'inwardIssue', 'outwardIssue', 'type', 'linkType'] };
/** The fields of a call that are not in the list (a nested one as `a.b`); null when the call's fields are not known. */
function otherFields(kind: string, callInput: string | null | undefined): string[] | null {
  if (!callInput) return null;
  let o: unknown;
  try { o = JSON.parse(callInput); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const ok = ONLY[kind] ?? [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (!ok.includes(k)) { out.push(k); continue; }
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const k2 of Object.keys(v)) if (!ok.includes(`${k}.${k2}`)) out.push(`${k}.${k2}`);
  }
  return out;
}
const KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;

/** A branch the broad row never pushes to, by name: a trunk, a release or a published branch. */
const TRUNK = /^(develop|development|dev|trunk|stable|production|prod|staging|gh-pages|release|releases)$|^(release|releases|hotfix)[/-]|^v?\d+(\.(\d+|x))*$/i;
/** What a command may not hold for the broad row to let its API write go: a system people read or that holds more than code, whose writes have cards of their own. */
const NOT_BY_CURL = /slack\.com|atlassian\.(net|com)|jira|confluence|github(usercontent)?\.com|googleapis\.com|google\.com|api\.(anthropic|openai)\.com|claude\.ai|(discord|telegram|twilio|sendgrid|mailgun)\.|grafana|loki|kube|\bk8s\b|webhook/i;
/** A host inside a company or this network: it may be production. */
const inside = (host: string) => {
  const own = config.me.email.split('@')[1]?.toLowerCase();
  const h = host.toLowerCase().replace(/:\d+$/, '');
  return !h.includes('.') || /^[\d.:[\]a-f]+$/.test(h) || /\.(local|internal|corp|lan|intranet|svc|cluster)$/.test(h) || (!!own && (h === own || h.endsWith(`.${own}`) || h.includes(own.split('.')[0]!)));
};
const GH_API_PATH = /^\/?repos\/[\w.-]+\/[\w.-]+\/(pulls|issues)(\/[\w./-]*)?$/;

/**
 * What the broad row (`autopilot`) says about a call. It is a list of what goes, judged on the class the gate gave the
 * call and on what the command says; anything not on the list waits. Only commands: a connector's write (Slack, mail,
 * Jira, documents) is never on it. The refusals (a merge, a secret, two writes in one command, a write that does not
 * name its target) come before any rule is asked.
 */
export function pilot(f: CallFacts): AutoAnswer {
  const r = AUTOPILOT;
  const cmd = f.command ?? f.payload ?? '';
  if (f.tool !== 'Bash') return no(null, tr('autoRules.autopilotIsAboutCommands'));
  if (f.asks) return no(r, tr('autoRules.stillYoursTheCard'));
  switch (f.cls) {
    case 'code.push': {
      // The target says where it really goes only when the push was read in full (core/explicit.ts pushFacts): owner/repo:branch.
      const branch = /^[\w.-]+\/[\w.-]+:(.+)$/.exec(f.target ?? '')?.[1];
      if (!branch || /--delete\b|--mirror\b|--all\b|--tags\b|\s-d\s|\bgit\b[^\n;&|]*\s(-c|--config-env)[\s=]/.test(cmd)) return no(r, tr('autoRules.stillYoursThisPush'));
      return isLine(branch) || TRUNK.test(branch) ? no(r, tr('autoRules.stillYoursIsA', { branch })) : yes(r, tr('autoRules.aPushToThe', { branch }));
    }
    case 'code.push.force': return no(r, tr('autoRules.stillYoursAForce'));
    case 'code.approve': return no(r, tr('autoRules.stillYoursApprovingA'));
    case 'code.open': case 'code.edit': case 'code.comment': case 'code.review': case 'code.issue': return yes(r, tr('autoRules.aPrOrIssue'));
    case 'code.api': {
      const path = f.target ?? '';
      const plain = GH_API_PATH.test(path) && !/\/merge\b|\.\./.test(path) && !/(-X|--method)[\s=]*["']?DELETE/i.test(cmd);
      return plain || /^\s*gh\s+run\s+(rerun|cancel)\s[^\n;&|]*$/.test(cmd) ? yes(r, tr('autoRules.aPrOrIssue')) : no(r, tr('autoRules.stillYoursThisIs'));
    }
    case 'api.write': {
      const host = f.target;
      if (!host) return no(r, tr('autoRules.stillYoursTheCommand'));
      if (NOT_BY_CURL.test(cmd) || NOT_BY_CURL.test(host) || inside(host)) return no(r, tr('autoRules.stillYoursItGoes', { host }));
      return yes(r, tr('autoRules.aCommandLineWrite', { host }));
    }
    default: return no(null, tr('autoRules.autopilotDoesNotCover'));
  }
}

/**
 * What the rules say about one call: the row made for this kind of step first, then the broad one. A row that is on
 * and whose conditions hold answers; with none, the card says what the narrower row said, unless no row but the broad
 * one is about the call.
 */
export async function evaluate(f: CallFacts, live: boolean): Promise<AutoAnswer | null> {
  // Started by a message from outside, and the user has no part in it yet: each write is theirs to decide.
  if (isLimited(f.task)) return no(null, tr('autoRules.aMessageStartedThis'));
  const a = await judge(f, live);
  if (a?.would && a.rule && ruleOn(a.rule)) return a;
  const p = pilot(f);
  if (p.rule && ruleOn(AUTOPILOT)) return p;
  return a && !a.rule && p.would ? p : a;
}

/**
 * What the narrow rows say about one call. `live`: the call is being made now, so GitHub and Jira may be asked. Read back
 * from a row (`live` false) only what the row and what is kept can answer is answered: null means "not known", and
 * nothing is written for that row.
 */
async function judge(f: CallFacts, live: boolean): Promise<AutoAnswer | null> {
  const cat = current();
  const got = cat.commit ? resolve(cat, { tool: f.tool, cls: f.cls, target: f.target, payload: f.payload, command: f.command }) : null;
  if (!got || got.kind === CUSTOM) return no(null, tr('autoRules.noAutoRuleCan'));
  const def = cat.actions.find((a) => a.id === got.kind);
  if (!def) return no(null, tr('autoRules.noAutoRuleCan'));
  // The catalog names a call by its words; the gate's class is what the call does. When the two differ (a `+refspec`
  // push reads as a plain push and is a force push), the class wins and no rule covers it.
  if (def.cls !== f.cls || f.cls === 'code.push.force') return no(null, tr('autoRules.noAutoRuleCanCover', { cls: f.cls }));
  if (def.effects.attests) return no(null, tr('autoRules.noAutoRuleCanCoverThis'));
  if (def.effects.text) return no(null, tr('autoRules.noAutoRuleCanCoverThisIt'));
  const t = taskFacts(f.task);
  const p = got.params as Record<string, string | undefined>;
  let specific: AutoAnswer | null = null;
  // What no redo may stand in for either: a release line, a status that speaks for you, a call with fields no rule knows.
  let never = false;
  const stop = (a: AutoAnswer): AutoAnswer => { never = true; return a; };

  if (got.kind === 'git.push.ticket_branch' || got.kind === 'git.push.branch') {
    const rule = 'own.push';
    const branch = String(p.branch ?? '');
    const push = plainPush(f.command);
    const key = holdsTicket(branch, t.tickets);
    // Where the push really goes: the remote's push URL in that folder, which a session could have pointed elsewhere.
    const goes = push && live && f.cwd ? await outside.pushSlug(push.dir ? (push.dir.startsWith('/') ? push.dir : `${f.cwd}/${push.dir}`) : f.cwd, push.remote) : undefined;
    specific = isLine(branch) ? stop(no(rule, tr('autoRules.stillYoursIsARelease', { branch })))
      : !push || push.dst !== branch ? stop(no(rule, tr('autoRules.stillYoursNotOne')))
      : !config.gate.ownRemotes.includes(push.remote) ? stop(no(rule, tr('autoRules.stillYoursTheRemote', { remote: push.remote })))
      : live && (goes ?? '').toLowerCase() !== String(p.repo ?? '').toLowerCase() ? stop(no(rule, tr('autoRules.stillYoursThisRemote', { goes, hasGoes: goes != null, repo: p.repo })))
      : !applies(rule, t.template) ? notHere(rule, t.template)
      : !key ? no(rule, tr('autoRules.stillYoursTheBranch'))
      : yes(rule, tr('autoRules.theBranchBelongsTo', { branch, key }));
  } else if (got.kind === 'github.pr.set_reviewers' || got.kind === 'github.pr.ready') {
    const rule = 'own.pr.housekeeping';
    if (!applies(rule, t.template)) specific = notHere(rule, t.template);
    else if (!live) return null;
    else {
      const pr = p.repo && p.pr ? await outside.pr(String(p.repo), String(p.pr)) : null;
      const key = pr ? holdsTicket(pr.head, t.tickets) : null;
      specific = !pr ? no(rule, tr('autoRules.stillYoursThePr'))
        : !config.me.githubLogin || pr.author.toLowerCase() !== config.me.githubLogin.toLowerCase() ? no(rule, tr('autoRules.stillYoursThePrWas', { author: pr.author }))
        : !key ? no(rule, tr('autoRules.stillYoursThePrs'))
        : yes(rule, tr('autoRules.aPrYouOpened', { key }));
    }
  } else if (got.kind === 'jira.transition') {
    const rule = 'own.ticket.move';
    const ticket = String(p.ticket ?? '');
    const id = String(p.transition ?? '');
    const extra = otherFields(got.kind, f.callInput);
    // The status it leads to is read whether or not the rule applies to this task: a redo must know it too. A call
    // being made asks Jira; a row read back uses what was kept for that ticket.
    let to: string | undefined;
    let offered = true;
    if (live) {
      const list = await outside.transitions(ticket);
      if (list) { const m = moves(); for (const x of list) if (x.to) m[moveKey(ticket, x.id)] = x.to; kv.set(MOVES, m); to = list.find((x) => x.id === id)?.to; offered = to !== undefined; }
    } else to = moves()[moveKey(ticket, id)];
    if (!live && (to === undefined || extra === null)) return null;
    specific = extra === null ? stop(no(rule, tr('autoRules.stillYoursTheCalls')))
      : extra.length ? stop(no(rule, tr('autoRules.stillYoursTheCall', { extra: extra.join(tr('common.and')) })))
      : !offered ? stop(no(rule, tr('autoRules.stillYoursJiraDoes', { id, ticket })))
      : !to ? stop(no(rule, tr('autoRules.stillYoursTheNew')))
      : ATTESTS.test(to) ? stop(no(rule, tr('autoRules.stillYoursMovingIt', { to })))
      : !applies(rule, t.template) ? notHere(rule, t.template)
      : !t.tickets.has(ticket) ? no(rule, tr('autoRules.stillYoursIsNot', { ticket }))
      : yes(rule, tr('autoRules.isTheTasksOwn', { ticket, to }));
  } else if (got.kind === 'jira.link') {
    const rule = 'ticket.link';
    const extra = otherFields(got.kind, f.callInput);
    // The two ends are the call's own two fields, each exactly a ticket key: a key in any other text does not count.
    const ends = f.input ? [f.input.inwardIssue, f.input.outwardIssue].map((x) => (typeof x === 'string' ? x.trim() : '')) : null;
    if (!live && (extra === null || !ends)) return null;
    const other = (ends ?? []).filter((k) => !t.tickets.has(k));
    specific = extra === null || !ends ? stop(no(rule, tr('autoRules.stillYoursTheCalls')))
      : extra.length ? stop(no(rule, tr('autoRules.stillYoursTheCall', { extra: extra.join(tr('common.and')) })))
      : !ends.every((k) => KEY_RE.test(k)) || ends[0] === ends[1] ? stop(no(rule, tr('autoRules.stillYoursTheTwo')))
      : other.length ? no(rule, tr('autoRules.stillYoursOneOther', { other: other.join(tr('common.and')), n: other.length }))
      : yes(rule, tr('autoRules.areBothInThe', { ends: ends.join(tr('common.and')) }));
  }

  // A redo: the very call you approved before in this task, unedited, and a step that writes nothing people read.
  // "The very call": the same catalog action with the same parameters, the same command word for word (a switch such
  // as --undo is not a parameter), and for a connector call the same fields. What a push sends is new each time; its
  // command is the same.
  let redo: AutoAnswer | null = null;
  if (f.task && !never) {
    const prev = db.prepare(`SELECT id, tool, kind, params, command, call_payload, call_input FROM actions WHERE fingerprint = ? AND state = 'executed' AND decided_at IS NOT NULL AND edited_payload IS NULL AND follows IS NULL AND granted IS NULL${f.before !== undefined ? ' AND n < ?' : ''} ORDER BY n DESC LIMIT 5`)
      .all(...(f.before !== undefined ? [f.fingerprint, f.before] : [f.fingerprint])) as { id: string; tool: string; kind: string | null; params: string | null; command: string | null; call_payload: string | null; call_input: string | null }[];
    const words = (x: string | null | undefined) => (x ?? '').replace(/\s+/g, ' ').trim();
    const same = prev.find((r) => r.kind === got.kind && stable(r.params ? JSON.parse(r.params) : {}) === stable(got.params)
      && words(r.command) === words(f.command)
      && (f.command ? true : r.tool === f.tool && words(r.call_payload) === words(f.payload) && f.callInput != null && r.call_input === f.callInput));
    if (same) redo = yes('redo.step', tr('autoRules.youApprovedThisVery', { id: same.id }));
  }
  // Two rules may cover one call: the one that is switched on answers; with neither on, the one about this kind of
  // action, so the card and the page count it under that rule.
  if (specific?.would && specific.rule && ruleOn(specific.rule)) return specific;
  if (redo && ruleOn('redo.step')) return redo;
  if (specific?.would) return specific;
  return redo ?? specific ?? no(null, tr('autoRules.thereIsNoAuto'));
}

/** Keeps an answer on its action. */
export function note(id: string, a: AutoAnswer | null): void {
  if (a) db.prepare('UPDATE actions SET auto_rule = ?, auto_would = ?, auto_why = ? WHERE id = ?').run(a.rule, a.would ? 1 : 0, a.why.slice(0, 400), id);
}

/** The hint a card shows, from what was kept on its row. */
export function hintOf(r: { auto_rule: string | null; auto_would: number | null; auto_why: string | null }): AutoHint | null {
  if (r.auto_why == null) return null;
  return { rule: r.auto_rule, title: r.auto_rule ? ruleTitle(r.auto_rule) : null, would: !!r.auto_would, on: r.auto_rule ? ruleOn(r.auto_rule) : false, why: r.auto_why };
}

// ---------- rows from before the rules: judged once, from what the row holds ----------

const BACK_DAYS = 30;
let backfilling = false;
/** Judges the recent actions that carry no answer yet (made before a rule existed), a few at a time. Asks nobody outside. */
export async function backfill(): Promise<number> {
  if (backfilling) return 0;
  backfilling = true;
  let done = 0;
  try {
    const since = new Date(Date.now() - BACK_DAYS * 864e5).toISOString();
    const rows = db.prepare("SELECT id, n, task, tool, class, target, payload, call_payload, call_input, command, fingerprint FROM actions WHERE created_at > ? AND auto_why IS NULL AND account IS NULL AND state != 'refused' AND tool NOT IN ('lazywhale', 'unseen') AND granted IS NULL AND follows IS NULL AND class NOT IN ('page.publish', 'code.push.own') ORDER BY n")
      .all(since) as { id: string; n: number; task: string | null; tool: string; class: string; target: string | null; payload: string | null; call_payload: string | null; call_input: string | null; command: string | null; fingerprint: string }[];
    for (const r of rows) {
      const a = await evaluate({ task: r.task, tool: r.tool, cls: r.class, target: r.target, payload: r.call_payload ?? r.payload, command: r.command, callInput: r.call_input, fingerprint: r.fingerprint, before: r.n }, false).catch(() => null);
      if (a) { note(r.id, a); done++; }
      if (done % 200 === 199) await new Promise((res) => setImmediate(res));
    }
  } finally { backfilling = false; }
  if (done) changed('actions');
  return done;
}

// ---------- the page ----------

const badOf = (outcome: string | null): string | null => { try { return outcome ? (JSON.parse(outcome) as { bad?: string | null }).bad ?? null : null; } catch { return null; } };

/** How many different tasks a rule that is off must have covered, with none of them rejected, before LazyWhale says it could be turned on. A number, with no waiting time. */
export const READY_TASKS = 10;

export function view(days = 14): AutoRulesView {
  const d = [7, 14, 30].includes(days) ? days : 14;
  const since = new Date(Date.now() - d * 864e5).toISOString();
  const rules: AutoRuleView[] = RULES.map((def) => {
    const on = ruleOn(def.id);
    // What really went out on this rule.
    const names = [def.id, ...(def.grants ?? [])];
    const ranWhere = def.id === 'follow.port' ? 'follows IS NOT NULL' : def.id === 'page.publish' ? "class = 'page.publish'" : `granted IN (${names.map(() => '?').join(',')})`;
    const ran = db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT task) AS tasks FROM actions WHERE created_at > ? AND state = 'executed' AND ${ranWhere}`)
      .get(since, ...(ranWhere.startsWith('granted') ? names : [])) as { n: number; tasks: number };
    // What it would have let through while it waited for you instead.
    const rows = db.prepare("SELECT id, task, summary, state, reject_reason, chosen, decided_at, created_at FROM actions WHERE created_at > ? AND auto_rule = ? AND auto_would = 1 AND granted IS NULL ORDER BY n DESC")
      .all(since, def.id) as { id: string; task: string | null; summary: string; state: string; reject_reason: string | null; chosen: string | null; decided_at: string | null; created_at: string }[];
    // Approved: you clicked and it went out (or is on its way). Differing: you rejected it, chose another option, or set it aside.
    const approved = rows.filter((r) => (r.state === 'executed' || r.state === 'approved') && r.decided_at);
    const differ = rows.filter((r) => r.state === 'rejected' || r.state === 'redirected' || r.state === 'ignored');
    const waitMs = approved.reduce((s, r) => s + Math.max(0, Date.parse(r.decided_at!) - Date.parse(r.created_at)), 0);
    const tasks = new Set(rows.map((r) => r.task).filter(Boolean)).size;
    // What went out on it lately, newest first, and what became of each afterwards (outcomes.ts).
    const recent = (db.prepare(`SELECT id, task, summary, executed_at, outcome FROM actions WHERE created_at > ? AND state = 'executed' AND ${ranWhere} ORDER BY n DESC LIMIT 8`)
      .all(since, ...(ranWhere.startsWith('granted') ? names : [])) as { id: string; task: string | null; summary: string; executed_at: string | null; outcome: string | null }[])
      .map((r) => ({ id: r.id, task: r.task, summary: r.summary, at: r.executed_at ?? '', bad: badOf(r.outcome) }));
    // Undone afterwards, or marked by you: among what ran on it and among what it would have let through.
    const bad = (db.prepare(`SELECT COUNT(*) AS n FROM actions WHERE created_at > ? AND outcome LIKE '%"bad":"%' AND ((state = 'executed' AND ${ranWhere}) OR (auto_rule = ? AND auto_would = 1))`)
      .get(since, ...(ranWhere.startsWith('granted') ? names : []), def.id) as { n: number }).n;
    const narrowed = !on ? narrowedOf()[def.id] ?? null : null;
    return {
      id: def.id, title: pick(def.title), covers: pick(def.covers), on, defaultOn: def.defaultOn, templates: def.templates ?? [], judged: !def.grants && !def.legacy,
      ran: ran.n, ranTasks: ran.tasks,
      would: rows.length, wouldTasks: tasks, approved: approved.length, waiting: rows.filter((r) => r.state === 'pending').length, waitHours: Math.round(waitMs / 360_000) / 10,
      differ: differ.slice(0, 50).map((r) => ({ id: r.id, task: r.task, summary: r.summary, at: r.decided_at ?? r.created_at, reason: r.state === 'redirected' ? tr('autoRules.youChoseOther', { chosen: r.chosen, hasChosen: r.chosen != null }) : r.state === 'ignored' ? tr('autoRules.youSetItAside') : r.reject_reason ?? '' })),
      differs: differ.length,
      recent, bad, narrowed,
      ready: def.id !== AUTOPILOT && !on && tasks >= READY_TASKS && differ.length === 0 && bad === 0 && !narrowed,
    };
  });
  return { days: d, rules, on: rules.filter((r) => r.on).length, total: rules.length, canRestore: !!stored().saved, readyTasks: READY_TASKS };
}
