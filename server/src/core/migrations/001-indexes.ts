import type { Migration } from '../migrations.ts';

/*
 * Indexes for the queries the page snapshot and the timers run most often:
 * recent messages by time, tasks by state and update time, a task's sessions, pending and recent actions, a task's
 * chat. Adds only; no row changes.
 */
export const indexes: Migration = {
  version: 1,
  name: 'indexes for the hot queries',
  up: (db) => db.exec(`
    CREATE INDEX IF NOT EXISTS signals_created ON signals (created_at);
    CREATE INDEX IF NOT EXISTS tasks_state ON tasks (state);
    CREATE INDEX IF NOT EXISTS tasks_updated ON tasks (updated_at);
    CREATE INDEX IF NOT EXISTS sessions_task ON sessions (task);
    CREATE INDEX IF NOT EXISTS actions_state ON actions (state);
    CREATE INDEX IF NOT EXISTS actions_created ON actions (created_at);
    CREATE INDEX IF NOT EXISTS dispatch_scope ON dispatch (scope);
    CREATE INDEX IF NOT EXISTS dispatch_task ON dispatch (task);
  `),
};
