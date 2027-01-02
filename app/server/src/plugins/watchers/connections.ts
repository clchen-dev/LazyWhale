import type { AppConnect, AppConnection, AppSetup, ConnectionTest, ConnectorHealth, WatchHealth, WatchId } from '@ws/shared';
import type { Text } from '@lazywhale/plugin-sdk';
import { connectorOn, whoAt } from '../../core/appConnectors.ts';
import { type App, appOf, apps, needed, readsOf } from '../../core/connectorList.ts';
import { needsSetup, setupOf } from '../../core/filledIn.ts';
import { boxAddress, isBox } from '../../core/mailbox.ts';
import { tr, pick } from '../../i18n.ts';
import { changed } from '../../bus.ts';
import { accountOf, failedOf, rememberAccount, rememberFailure } from '../../signals/accounts.ts';
import { blocks, checkConnectors, CONNECTOR_SETTINGS_URL, connectorHealth, type ConnectorId, RECHECK_MS } from '../../signals/connectors.ts';
import { lookAgain, watched } from './watchers.ts';
import { claudeConnector, type Way, wayOf } from './ways.ts';

/*
 * The Connectors page (docs/CONNECTORS.md): one row per sign-in, as the plugins declare them (core/connectorList.ts), made from the
 * connector checks and the watchers' health,
 * and a test that asks the app itself. A sign-in may bring several things (Atlassian: Jira and Confluence). Whether it can
 * be reached does not depend on whether the message watcher looks at it (watches.ts). It only reads; the ways to connect
 * are the ones the readers use (app/server/src/signals).
 */

/** The address-and-code form of an app that is connected on the page, in the page's language. */
const formOf = (a: App): AppConnect | null => a.form && { example: a.form.example, code: say(a.form.code), url: a.form.url, steps: a.form.steps.map(say) };
const say = (t: Text) => pick(t);

const VIA: Record<Way, () => string> = {
  cli: () => tr('connections.itsOwnProgramOn'),
  oauth: () => tr('connections.signedInOnIts'),
  own: () => tr('connections.itsPluginConnectsIt'),
  token: () => tr('connections.anApiTokenDirectly'),
  claude: () => tr('connections.throughClaude'),
  code: () => tr('connections.theMailboxItselfRead'),
};
/** Where there is more to say about one app than its way. */
const VIA_APP: Record<string, () => string> = { github: () => tr('connections.thisMacsOwnGh') };
/** What gh says when nobody is signed in. */
const NO_GH = /gh auth login|not logged in/i;
/** What it says when this Mac has no gh at all. */
const NO_PROGRAM = /spawn gh ENOENT/;
const GH_URL = 'https://cli.github.com';

interface RowState {
  /** What each part brings is on (its plugin) and looked at (the message watcher). */
  parts: AppConnection['parts'];
  account: string | null;
  /** The last check of the claude.ai connector, for an app read through Claude. */
  conn?: ConnectorHealth | null;
  /** Why the last test failed, for one nobody looks at. */
  failed?: string | null;
  connect?: AppConnect | null;
  /** A mailbox: whether an address was given. */
  connected?: boolean;
  /** What it has to know about the user. */
  setup?: AppSetup[];
}

/** One app's row from what is known about it. `health`: every watcher's. */
export function rowOf(app: { id: string; name: string; category: App['category'] }, via: Way, health: WatchHealth[], o: RowState): AppConnection {
  const sources = o.parts.map((p) => p.id), all = health.filter((h) => sources.includes(h.source)), mine = all.filter((h) => h.state !== 'off');
  const conn = via === 'claude' ? o.conn ?? null : null;
  const down = mine.find((h) => h.state === 'down'), retrying = mine.find((h) => h.state === 'retrying'), note = mine.find((h) => h.error);
  const failed = mine.length || conn ? null : o.failed ?? null;
  // Only the looks need it: an app nobody watches is as connected as it was, and tasks can use it.
  const asks = o.parts.some((p) => p.on && p.watched) && !!o.setup?.some((x) => !x.value);
  const noProgram = app.id === 'github' && NO_PROGRAM.test((down ?? retrying)?.error ?? failed ?? '');
  const signedOut = conn?.state === 'auth' || mine.some((h) => h.problem === 'sign-in') || (app.id === 'github' && NO_GH.test((down ?? retrying)?.error ?? failed ?? ''));
  const missing = conn?.state === 'missing', waits = mine.some((h) => h.problem === 'rate-limit');
  const known = mine.some((h) => h.lastOkAt) || (!mine.length && (conn ? conn.state === 'ok' : !!o.account || all.some((h) => h.lastOkAt)));
  const state: AppConnection['state'] = !o.parts.some((p) => p.on) ? 'off'
    // One nobody asks for messages is simply not connected yet; one that is looked at is in trouble.
    : o.connected === false || (missing && !mine.length) ? 'none'
      : noProgram || (!signedOut && !missing && asks) ? 'setup'
      : signedOut || missing || down || failed ? 'bad' : retrying ? 'retrying' : known ? 'ok' : 'starting';
  const live = state !== 'off' && state !== 'none' && state !== 'setup';
  const raw = !live ? null : conn && (missing || conn.state === 'auth') ? conn.text : (down ?? retrying ?? note)?.error ?? failed;
  const plain = state === 'off' ? tr('common.itsPluginIsOff')
    : state === 'none' ? (missing ? tr('connections.addItInClaudes') : null)
      : state === 'setup' ? (noProgram ? tr('connections.ghIsNotInstalled') : tr('connections.fillInBelow', { what: o.setup!.filter((x) => !x.value).map((x) => x.title).join(tr('common.and')) }))
      : signedOut ? tr('connections.notSignedInOr')
        : missing ? tr('connections.thisAppIsNot')
          : failed ? tr('connections.theLastTestDid')
            : state === 'bad' ? tr('connections.cannotReachItStill')
              : state === 'retrying' && waits ? tr('connections.itAskedToBe')
                : state === 'retrying' ? tr('connections.theLastLookFailed') : raw;
  const broken = state === 'bad' || state === 'retrying';
  const ok = (mine.length ? mine : all).map((h) => h.lastOkAt).filter((x): x is string => !!x).sort();
  return {
    id: app.id, name: app.name, category: app.category, state, signedOut: live && state === 'bad' && signedOut, account: o.account, via: { kind: via, text: (VIA_APP[app.id] ?? VIA[via])() }, text: plain, detail: raw === plain ? null : raw,
    fixUrl: noProgram ? GH_URL : broken || missing ? conn?.fixUrl ?? null : null,
    fixCommand: noProgram ? 'gh auth login' : broken ? conn?.fixCommand ?? (app.id === 'github' && signedOut ? 'gh auth login' : null) : null,
    // As fresh as the older of its looks.
    lastOkAt: state === 'none' ? null : ok[0] ?? null, connect: o.connect ?? null, setup: o.setup ?? [], parts: o.parts,
    manageUrl: via === 'claude' && live ? CONNECTOR_SETTINGS_URL : null,
  };
}

/** Every sign-in, in the page's order. */
export async function listConnections(health: WatchHealth[]): Promise<AppConnection[]> {
  const conns = connectorHealth();
  return Promise.all(apps().filter((a) => a.parts.length).map(async (a) => {
    const via = await wayOf(a), first = a.parts[0]!.source, c = claudeConnector(a.id);
    const box = isBox(a.id) ? { account: boxAddress(a.id), connected: !!boxAddress(a.id), connect: formOf(a) } : null;
    const named = a.parts.filter((p) => p.source === p.id).length > 1;
    const parts = a.parts.filter((p) => needed(p) !== 0).map((p) => ({ id: p.id, title: say(p.title), named, reads: readsOf(p).map(say), on: connectorOn(p.id), watched: !!p.watch && watched(p.id) }));
    return rowOf({ id: a.id, name: say(a.title), category: a.category }, via, health, { parts, account: accountOf(first, via), conn: c ? conns[c] ?? null : null, failed: failedOf(first, via), setup: setupOf(a), ...box });
  }));
}

/**
 * The watchers check the connectors they read through before a look. Others are checked when the page is opened: one
 * nobody looks at now (never checked, not in order a while ago, or a day old), and one whose looks stopped because the
 * login ran out, so that signing in again is noticed. It costs no model call. Waits for nothing.
 */
const DAY = 86_400_000;
export async function checkUnwatched(check = checkConnectors): Promise<void> {
  const conns = connectorHealth(), ids: ConnectorId[] = [];
  for (const a of apps()) {
    const id = claudeConnector(a.id);
    if (!id || !a.parts.some((p) => connectorOn(p.id)) || await wayOf(a) !== 'claude') continue;
    const c = conns[id], age = c ? Date.now() - Date.parse(c.checkedAt) : Infinity;
    if (a.parts.some((p) => watched(p.id)) && !needsSetup(a.id) && !blocks(c)) continue;
    if (age > (c?.state === 'ok' ? DAY : RECHECK_MS)) ids.push(id);
  }
  if (!ids.length) return;
  const after = await check(ids);
  for (const id of ids) if (after[id]?.state === 'ok') lookAgain(id);
  changed('signal-watch');
}

/** Asks the app itself whether we are signed in, and as whom. Never throws: a reason is an answer. */
export async function testConnection(id: string, by: { check: typeof checkConnectors; whoami?: (signal: AbortSignal, source: WatchId) => Promise<string> } = { check: checkConnectors }): Promise<ConnectionTest> {
  const app = appOf(id)!, first = app.parts[0]!.source;
  let via: Way | null = null;
  try {
    via = await wayOf(app);
    const claude = via === 'claude' ? claudeConnector(app.id) : null;
    if (claude) {
      const c = (await by.check([claude]))[claude]!;
      if (c.state === 'ok') lookAgain(app.id);
      changed('signal-watch');
      return { ok: c.state === 'ok', text: c.text, account: null };
    }
    const signal = AbortSignal.timeout(20_000);
    // Each thing it brings is asked: a token may open one and not the other. Slack's two are one.
    const ask = [...new Set(app.parts.filter((p) => connectorOn(p.id)).map((p) => p.source))];
    const names = await Promise.all((ask.length ? ask : [first]).map(async (src) => {
      try { return await (by.whoami ?? ((s: AbortSignal, x: WatchId) => whoAt(x, s)))(signal, src); }
      catch (e) { throw new Error(ask.length > 1 ? `${say(app.parts.find((p) => p.id === src)!.title)}: ${(e as Error).message}` : (e as Error).message); }
    }));
    const account = names[0]!;
    rememberAccount(first, via, account);
    lookAgain(app.id);
    return { ok: true, text: tr('connections.connectedAs', { account }), account };
  } catch (e) {
    const why = (e as Error).message;
    if (via) rememberFailure(first, via, why);
    return { ok: false, text: NO_PROGRAM.test(why) ? tr('connections.ghIsNotInstalled') : NO_GH.test(why) ? tr('connections.notSignedInRun') : why, account: null };
  }
}
