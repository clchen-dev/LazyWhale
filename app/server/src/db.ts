import Database from 'better-sqlite3';
import { chmodSync, mkdirSync } from 'node:fs';
import { config } from './config.ts';
import { dailyBackup, migrate, undoUpgrade } from './core/migrations.ts';
import { databaseFile } from './core/oldNames.ts';
import { MIGRATIONS } from './core/migrations/index.ts';
import { renameOldClasses } from './core/migrations/002-neutral-actions.ts';
import { renameOwn } from './core/migrations/003-own-name.ts';
import { logger } from './core/log.ts';

const log = logger('db');

// The data folder holds task goals, messages from Slack, Jira and mail, held payloads and the hook secret: only you may
// read it. Set at every start, so a folder made before (0755) is closed too (docs/SECURITY-UPGRADE.md S18).
mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
try { chmodSync(config.dataDir, 0o700); } catch (e) { log.warn(`could not make ${config.dataDir} private: ${(e as Error).message}`); }
{
  const file = databaseFile(config.dataDir);
  const copy = undoUpgrade(file, config.dataDir, Math.max(0, ...MIGRATIONS.map((m) => m.version)));
  if (copy) log.warn(`the update was taken back: the database is the copy from before it again (${copy})`);
}
export const db = new Database(databaseFile(config.dataDir));
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

// Prepared statements are kept by their SQL and reused: the snapshot and the timers run the same few hundred queries
// over and over. The newest 400 are kept (SQL built with a varying number of ? never fills it with one kind).
// No code here holds a statement open across calls (no .iterate()), so reuse is safe.
{
  const raw = db.prepare.bind(db);
  const kept = new Map<string, ReturnType<typeof raw>>();
  db.prepare = ((sql: string) => {
    let st = kept.get(sql);
    if (st) { kept.delete(sql); kept.set(sql, st); return st; }
    st = raw(sql);
    kept.set(sql, st);
    if (kept.size > 400) kept.delete(kept.keys().next().value!);
    return st;
  }) as typeof db.prepare;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS resolved (id TEXT PRIMARY KEY, how TEXT, at TEXT NOT NULL);

  -- One row per task. id is "M-<n>".
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, n INTEGER NOT NULL UNIQUE, title TEXT NOT NULL, goal TEXT NOT NULL, template TEXT NOT NULL,
    source_key TEXT, source_url TEXT, state TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'today', project TEXT,
    workdir TEXT, summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT, teardown_at TEXT
  );
  CREATE INDEX IF NOT EXISTS tasks_source ON tasks (source_key);

  -- The resource ledger: everything a task holds, and whether it was released.
  CREATE TABLE IF NOT EXISTS resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, kind TEXT NOT NULL, handle TEXT NOT NULL, note TEXT,
    state TEXT NOT NULL DEFAULT 'held', created_at TEXT NOT NULL, released_at TEXT, release_after TEXT, error TEXT
  );
  CREATE INDEX IF NOT EXISTS resources_task ON resources (task);

  -- Outward actions the gate held, with what happened to them.
  CREATE TABLE IF NOT EXISTS actions (
    id TEXT PRIMARY KEY, n INTEGER NOT NULL UNIQUE, task TEXT, session TEXT, tool TEXT NOT NULL, class TEXT NOT NULL,
    target TEXT, summary TEXT NOT NULL, payload TEXT NOT NULL, fingerprint TEXT NOT NULL, confidence REAL, claims TEXT,
    why TEXT, ceiling TEXT NOT NULL, earned TEXT NOT NULL, would_auto INTEGER NOT NULL, reason TEXT NOT NULL,
    state TEXT NOT NULL, edited_payload TEXT, reject_reason TEXT, result TEXT,
    created_at TEXT NOT NULL, decided_at TEXT, executed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS actions_task ON actions (task);

  -- What a session declared before trying an outward write (propose_action): matched to the held call.
  CREATE TABLE IF NOT EXISTS proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, task TEXT, class TEXT, target TEXT, content TEXT,
    confidence REAL, claims TEXT, why TEXT, used INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, task TEXT, role TEXT NOT NULL DEFAULT 'worker', cwd TEXT NOT NULL, target TEXT,
    state TEXT NOT NULL, title TEXT NOT NULL, transcript TEXT, last_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
    text TEXT, url TEXT, tag TEXT, source TEXT, next TEXT, owner TEXT, at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS events_task ON events (task, id);

  -- What a session said back to you, and a finished task's conclusion: the result cards of the 等你 page (results.ts).
  CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT, session TEXT, kind TEXT NOT NULL, title TEXT NOT NULL,
    body TEXT NOT NULL, links TEXT NOT NULL DEFAULT '[]', chat_id INTEGER, created_at TEXT NOT NULL, read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS results_open ON results (read_at, created_at);

  CREATE TABLE IF NOT EXISTS asks (
    id TEXT PRIMARY KEY, task TEXT, question TEXT NOT NULL, detail TEXT, options TEXT NOT NULL,
    blocking INTEGER NOT NULL, source TEXT, answer TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, answered_at TEXT
  );

  -- Signals from GitHub, Jira and Slack, and where each one went.
  CREATE TABLE IF NOT EXISTS signals (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, url TEXT,
    author TEXT, at TEXT NOT NULL, source_key TEXT, state TEXT NOT NULL, task TEXT, why TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS signals_state ON signals (state);
  -- A thread's messages are read by its key all over (the on-call page did 400 full scans a load without it, 12-11).
  CREATE INDEX IF NOT EXISTS signals_source_key ON signals (source_key);

  CREATE TABLE IF NOT EXISTS dispatch (
    id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, text TEXT NOT NULL, task TEXT, pending INTEGER NOT NULL DEFAULT 0,
    at TEXT NOT NULL
  );
`);

// Plans (plans.ts): a set of outward writes a session hands in to be decided on one card, and its items.
db.exec(`
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, n INTEGER NOT NULL UNIQUE, task TEXT NOT NULL, session TEXT, title TEXT NOT NULL, reason TEXT,
    state TEXT NOT NULL, hours INTEGER NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, expires_at TEXT,
    paused INTEGER NOT NULL DEFAULT 0, news TEXT, note TEXT
  );
  CREATE INDEX IF NOT EXISTS plans_task ON plans (task);
  CREATE TABLE IF NOT EXISTS plan_items (
    plan TEXT NOT NULL, idx INTEGER NOT NULL, key TEXT NOT NULL, tool TEXT NOT NULL, input TEXT NOT NULL, class TEXT NOT NULL,
    adapter TEXT, target TEXT, summary TEXT NOT NULL, payload TEXT NOT NULL, command TEXT, kind TEXT NOT NULL, tier TEXT NOT NULL,
    extra TEXT, after TEXT, state TEXT NOT NULL DEFAULT 'listed', action TEXT, used_at TEXT, PRIMARY KEY (plan, idx)
  );
`);

// Columns added after the first release.
const addColumn = (table: string, col: string, type: string) => {
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
};
addColumn('actions', 'command', 'TEXT');
addColumn('tasks', 'no_outward', 'TEXT');
// What runs a task's sessions: Claude Code, or an executor of a plugin (core/executors.ts), whose messages are kept here.
addColumn('tasks', 'executor', "TEXT NOT NULL DEFAULT 'claude'");
addColumn('sessions', 'executor', "TEXT NOT NULL DEFAULT 'claude'");
// Another agent took the task over (core/inUse.ts): the session it went on in, and the one it came from. `api`: the model
// API a sandboxed agent was started on.
addColumn('sessions', 'next', 'TEXT');
addColumn('sessions', 'prev', 'TEXT');
addColumn('sessions', 'api', 'TEXT');
// The added tools (core/addedTools.ts toolsStamp) an agent that reads them only at its start was started with.
addColumn('sessions', 'tools', 'TEXT');
db.exec('CREATE TABLE IF NOT EXISTS session_messages (session TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session, seq)) WITHOUT ROWID');
// Every conversation, kept for good (core/conversations.ts): AUTOINCREMENT, so a number is never used twice.
db.exec(`CREATE TABLE IF NOT EXISTS kept_conversations (
  n INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL UNIQUE, session TEXT, task TEXT, agent TEXT NOT NULL, title TEXT NOT NULL,
  intro TEXT NOT NULL, summary TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, first_at TEXT NOT NULL, last_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS kept_conversations_task ON kept_conversations (task)`);
// What the auto rules said about the call (autoRules.ts): the rule, whether its conditions held, and why.
addColumn('actions', 'auto_rule', 'TEXT');
addColumn('actions', 'auto_would', 'INTEGER');
addColumn('actions', 'auto_why', 'TEXT');
// What became of a write afterwards (outcomes.ts): JSON { bad, at, final, mark }.
addColumn('actions', 'outcome', 'TEXT');
// A task's LazyWhale chat lives in the dispatch table too: scope = the task id (null = the global chat); detail = the
// session's own words behind a summed-up reply.
addColumn('dispatch', 'scope', 'TEXT');
addColumn('dispatch', 'detail', 'TEXT');
addColumn('actions', 'brief', 'TEXT');
// What the held call itself sent: a later call is compared with this.
addColumn('actions', 'call_payload', 'TEXT');
// The session's proposal text when it says something else than the call sends (shown beside it on the card), and a
// connector call's other fields (canonical JSON, the parts the card shows replaced): an approval matches only the same.
addColumn('actions', 'declared', 'TEXT');
addColumn('actions', 'call_input', 'TEXT');
// The added Claude account (its email) a connector write goes out from; null: the primary.
addColumn('actions', 'account', 'TEXT');
// Resident tasks (kept awake from the page) never end on their own and don't use a session slot.
addColumn('tasks', 'resident', 'INTEGER NOT NULL DEFAULT 0');
addColumn('proposals', 'choice', 'TEXT');
// A pinned task is one you keep an eye on: it stays on the board and is never cleaned up while pinned.
addColumn('tasks', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
// What LazyWhale decided for a signal (note / task / routed) and what you then did with it (dismissed / handed to LazyWhale):
// the dispatcher reads the pairs to learn what you care about.
addColumn('signals', 'verdict', 'TEXT');
addColumn('signals', 'outcome', 'TEXT');
// 0-100 from the source, kind and urgency (plugins/watchers/rank.ts), set when the message arrives.
addColumn('signals', 'priority', 'INTEGER');
addColumn('signals', 'category', 'TEXT');
// Where a card came from when it was not asked for: 'follow' = made in the turn a LazyWhale follow-up woke the session for.
addColumn('actions', 'origin', 'TEXT');
addColumn('asks', 'origin', 'TEXT');
// A message written by a bot or an app (an alert post), where the reader could tell.
addColumn('signals', 'bot', 'INTEGER');
// A task that only gathers what belongs to it and has no session yet (tasks.ts `observe`): not on the board.
addColumn('tasks', 'observing', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
  -- What a task is about, beyond its one source_key: Slack threads, alert fingerprints, tickets (taskKeys.ts).
  CREATE TABLE IF NOT EXISTS task_keys (key TEXT NOT NULL, task TEXT NOT NULL, kind TEXT NOT NULL, by TEXT NOT NULL, why TEXT, at TEXT NOT NULL, PRIMARY KEY (key, task));
  CREATE INDEX IF NOT EXISTS task_keys_task ON task_keys (task);
  -- Tasks about the same thing that stay separate (related.ts); a < b, no direction.
  CREATE TABLE IF NOT EXISTS task_related (a TEXT NOT NULL, b TEXT NOT NULL, why TEXT, at TEXT NOT NULL, PRIMARY KEY (a, b));
  CREATE INDEX IF NOT EXISTS task_related_b ON task_related (b);
`);
// One row per conversation (a Slack thread or DM, a ticket, a PR, a page): how many messages, the last three as
// written, the earlier ones folded into short lines and a summary (plugins/watchers/conversations.ts).
db.exec(`CREATE TABLE IF NOT EXISTS conversations (
  key TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, url TEXT, count INTEGER NOT NULL,
  recent TEXT NOT NULL, earlier TEXT NOT NULL DEFAULT '[]', summary TEXT, summary_count INTEGER NOT NULL DEFAULT 0,
  first_at TEXT NOT NULL, last_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`);
addColumn('tasks', 'tags', "TEXT NOT NULL DEFAULT '[]'");
// Tasks from before tags get their template's tags (the map lives in config; read it lazily to avoid an import cycle).
void import('./config.ts').then(({ config }) => {
  for (const r of db.prepare("SELECT id, template FROM tasks WHERE tags = '[]'").all() as { id: string; template: string }[]) {
    const tags = config.tagsByTemplate[r.template];
    if (tags?.length) db.prepare('UPDATE tasks SET tags = ? WHERE id = ?').run(JSON.stringify(tags), r.id);
  }
});
addColumn('actions', 'choice', 'TEXT');
addColumn('actions', 'chosen', 'TEXT');
// PR review actions (app/server/src/prFollow.ts): which PR (owner/repo#n), its head commit and a hash of its changed lines
// when the card was made, the action whose approval this one followed, and what happened since the user's last review.
addColumn('actions', 'pr', 'TEXT');
addColumn('actions', 'head', 'TEXT');
addColumn('actions', 'patch', 'TEXT');
addColumn('actions', 'follows', 'TEXT');
// The cards an action goes out after (order.ts), as a JSON list of action ids; and the card that replaced this one.
addColumn('actions', 'needs', 'TEXT');
addColumn('actions', 'replaced_by', 'TEXT');
addColumn('proposals', 'needs', 'TEXT');
// The system an action goes to (slack, jira, github…), beside its neutral class (core/actions.ts).
addColumn('actions', 'adapter', 'TEXT');
addColumn('actions', 'prior', 'TEXT');

// The inbox (app/server/src/inbox.ts): every event LazyWhale has to deal with lands here first, written without a model call,
// and is handled later in batches of events about the same thing. Events only recorded for the log are born `done`.
db.exec(`
  CREATE TABLE IF NOT EXISTS inbox (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT, task TEXT, payload TEXT NOT NULL DEFAULT '{}',
    at TEXT NOT NULL, received_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'new', urgent INTEGER NOT NULL DEFAULT 0,
    batch TEXT, outcome TEXT, claimed_at TEXT, done_at TEXT
  );
  CREATE INDEX IF NOT EXISTS inbox_state ON inbox (state);
`);
// New messages that arrived for a card's task while it waited, and what LazyWhale made of them (keep / withdraw / revise).
addColumn('actions', 'news', 'TEXT');
// Follow-up (app/server/src/follow.ts): `follow` is 1 until the task is reported done with nothing left, closed or dropped;
// follow_at is when LazyWhale looks at it next, follow_on what it waits for, follow_n how many follow-ups ran with no
// activity from the user or the outside in between.
addColumn('tasks', 'follow', 'INTEGER NOT NULL DEFAULT 1');
addColumn('tasks', 'follow_at', 'TEXT');
addColumn('tasks', 'follow_on', 'TEXT');
addColumn('tasks', 'follow_n', 'INTEGER NOT NULL DEFAULT 0');
// follow_keep: whether the task stays open, and is followed up, after its session's part is done with something left
// for other people. NULL = the default of its template (config.follow.endTemplates); 1 / 0 = the user's own choice.
addColumn('tasks', 'follow_keep', 'INTEGER');
// The grant that let an action go out with no card (gate.ts addGrant); such a row earns its class nothing.
addColumn('actions', 'granted', 'TEXT');
// What the session says the card is about and what approving does (propose_action): the card's first two lines.
addColumn('proposals', 'background', 'TEXT');
// The questions (ask ids) an action rests on: it is approved once they are answered (gate.ts answersOf).
addColumn('proposals', 'asks', 'TEXT');
addColumn('actions', 'asks', 'TEXT');
addColumn('proposals', 'does', 'TEXT');
addColumn('actions', 'background', 'TEXT');
addColumn('actions', 'does', 'TEXT');

// Memory (app/server/src/memory.ts). The notes themselves are files in the workspace memory folder; a row here is what LazyWhale
// keeps about one: whether the user confirmed it, where it came from, how often it was picked and how often the same
// thing had to be said again. A candidate has no file yet (its text is in `draft`).
db.exec(`
  CREATE TABLE IF NOT EXISTS memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'other', state TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'session', draft TEXT,
    target TEXT, evidence TEXT NOT NULL DEFAULT '[]', applies TEXT NOT NULL DEFAULT '{}', confirmed TEXT,
    hash TEXT, seen_hash TEXT, mtime REAL, used INTEGER NOT NULL DEFAULT 0, last_used TEXT, missed INTEGER NOT NULL DEFAULT 0,
    missed_seen INTEGER NOT NULL DEFAULT 0, direct INTEGER NOT NULL DEFAULT 0, reviewed_at TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS memory_state ON memory (state);
  -- One row per correction the consolidation has read, and what it made of it.
  CREATE TABLE IF NOT EXISTS memory_log (ref TEXT PRIMARY KEY, at TEXT NOT NULL, verdict TEXT NOT NULL, memory INTEGER, run_at TEXT NOT NULL);
  -- Each time a note was given to a model call: where, for what, and what the user then did.
  CREATE TABLE IF NOT EXISTS memory_use (
    id INTEGER PRIMARY KEY AUTOINCREMENT, memory INTEGER NOT NULL, place TEXT NOT NULL, ref TEXT, at TEXT NOT NULL,
    flag INTEGER NOT NULL DEFAULT 0, outcome TEXT
  );
  CREATE INDEX IF NOT EXISTS memory_use_ref ON memory_use (place, ref);
  -- What LazyWhale did to the notes by itself (automatic mode), with what undo needs: the archived copies of the old text and
  -- its details file, the hash of the new text, the note's line in the index, and the row's fields before.
  CREATE TABLE IF NOT EXISTS memory_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, memory INTEGER, candidate INTEGER, file TEXT, name TEXT NOT NULL,
    summary TEXT NOT NULL, evidence TEXT NOT NULL DEFAULT '[]', before TEXT, before_more TEXT, after_hash TEXT, line TEXT,
    listed INTEGER NOT NULL DEFAULT 0, was TEXT NOT NULL DEFAULT '{}', undone_at TEXT
  );
`);
// What LazyWhale suggests as the answer to a session's question, from memory.
addColumn('asks', 'suggest', 'TEXT');
// Harness version (harness.ts): what drove a session; kept on the task and copied onto each action.
db.exec(`
  CREATE TABLE IF NOT EXISTS harness (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL, lazywhale TEXT NOT NULL, override TEXT NOT NULL, model TEXT NOT NULL, cli TEXT NOT NULL DEFAULT '',
    first_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS harness_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, session TEXT NOT NULL, harness TEXT NOT NULL, at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS harness_runs_task ON harness_runs (task, at);
`);
addColumn('tasks', 'harness', 'TEXT');
// The goal was made from someone else's message (core/fence.ts), and what the user themselves said about it since.
addColumn('tasks', 'from_message', 'INTEGER NOT NULL DEFAULT 0');
addColumn('tasks', 'own_words', 'TEXT');
addColumn('actions', 'harness', 'TEXT');
// The run id and model of the harness stamp the write carried (core/harnessStamp.ts stampOf): what went out through LazyWhale.
addColumn('actions', 'stamp_run', 'TEXT');
addColumn('actions', 'stamp_model', 'TEXT');
// An outward write LazyWhale itself makes once approved (gate.ts holdSystem): what to run, as JSON.
addColumn('actions', 'system', 'TEXT');
// What the action is part of, when that earns its level apart from the class's other actions: 'oncall'.
addColumn('actions', 'scope', 'TEXT');
// The catalog entry an action is (catalogLive.ts): its id or "custom", its parameters, the catalog commit read.
addColumn('actions', 'kind', 'TEXT');
addColumn('actions', 'params', 'TEXT');
addColumn('actions', 'catalog', 'TEXT');

const kvHooks = new Map<string, Set<() => void>>();
/** Small JSON key-value store for state that must survive restarts. */
export const kv = {
  get<T>(key: string): T | undefined {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  },
  set(key: string, value: unknown) {
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(key, JSON.stringify(value), new Date().toISOString());
    for (const f of kvHooks.get(key) ?? []) f();
  },
  /** Called after every set of `key`: lets a module keep a parsed copy and drop it when the value changes. */
  onSet(key: string, f: () => void) { const s = kvHooks.get(key) ?? new Set(); s.add(f); kvHooks.set(key, s); },
};

export const resolved = {
  has: (id: string) => !!db.prepare('SELECT 1 FROM resolved WHERE id = ?').get(id),
  add: (id: string, how: string) => db.prepare('INSERT OR REPLACE INTO resolved (id, how, at) VALUES (?, ?, ?)').run(id, how, new Date().toISOString()),
  /** Takes a mark back (something marked as done could not be delivered: it is tried again). */
  remove: (id: string) => { db.prepare('DELETE FROM resolved WHERE id = ?').run(id); },
};

export const now = () => new Date().toISOString();

// Slack signals stored before 2026-11-16 took their time from the small model, which wrote US Central times as
// +08:00, 14 hours early. The ts in the id is the true time: rewrite each one once, in the same UTC form new rows use
// (the list sorts `at` as text, so mixed offsets sorted wrong too).
export function fixSlackTimes(): number {
  const fix = db.prepare('UPDATE signals SET at = ? WHERE id = ?');
  let n = 0;
  for (const r of db.prepare("SELECT id, at FROM signals WHERE source = 'slack'").all() as { id: string; at: string }[]) {
    const ts = /^slack:[A-Z0-9]+\/(\d+\.\d+)$/.exec(r.id)?.[1];
    const at = ts ? new Date(Number(ts) * 1000).toISOString() : null;
    if (at && at !== r.at) n += fix.run(at, r.id).changes;
  }
  return n;
}
if (!kv.get('fix.slackAt')) { const n = fixSlackTimes(); kv.set('fix.slackAt', { at: now(), fixed: n }); }

// Numbered migrations after the tables above (core/migrations.ts): a backup first, then each in its own transaction.
// When none is due, a daily copy instead, so there is always a recent one to go back to.
export const migration = migrate(db, config.dataDir, MIGRATIONS);
// Rows an older build wrote after a rolled-back update still carry old action class names: rename them (repeatable).
try { const n = renameOldClasses(db); if (n) log.info(`renamed ${n} action rows written with old class names`); } catch (e) { log.warn('renaming old action classes failed:', e); }
try { renameOwn(db); } catch (e) { log.warn('renaming old values failed:', e); }
if (!migration.backup) { try { dailyBackup(db, config.dataDir); } catch (e) { log.warn('daily backup failed:', e); } }
