import { tr } from './i18n.ts';
import { taskOfWords, type SearchHit } from '@ws/shared';
import { db } from './db.ts';

/*
 * Find the task behind something: a ticket key, a PR number or link, a Slack link, a session id, a word from the
 * title or from what the session reported. Every task counts, closed and archived ones too. Each word of the query
 * must match somewhere in the same task (its fields, timeline, actions, resources or sessions); case does not matter.
 */

// The label is a function: the language is read when a search runs, not at import. The first source is the task itself.
const SOURCES: [() => string, string][] = [
  [() => tr('search.task'), "SELECT id AS task, id || ' ' || title || ' ' || goal || ' ' || coalesce(summary,'') || ' ' || coalesce(source_url,'') || ' ' || tags || ' ' || coalesce(workdir,'') AS t FROM tasks"],
  [() => 'session', "SELECT task, id || ' ' || title || ' ' || cwd || ' ' || coalesce(target,'') AS t FROM sessions WHERE task IS NOT NULL"],
  [() => tr('search.actions'), "SELECT task, id || ' ' || coalesce(target,'') || ' ' || summary || ' ' || coalesce(command,'') AS t FROM actions WHERE task IS NOT NULL"],
  [() => tr('search.resources'), "SELECT task, handle || ' ' || coalesce(note,'') AS t FROM resources"],
  [() => tr('search.timeline'), "SELECT task, title || ' ' || coalesce(text,'') || ' ' || coalesce(url,'') AS t FROM events"],
];

/** A GitHub PR link becomes its repo and number (actions name a PR as "3178" with "-R owner/repo"); a Slack link its
 * message id; any other link its path. */
function urlWords(w: string): string[] {
  const pr = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(w);
  if (pr) return [pr[1], pr[2]];
  const slack = /slack\.com\/archives\/[^/]+\/(p\d+)/.exec(w);
  if (slack) return [slack[1]];
  return [w.replace(/^https?:\/\/[^/]+\//, '').replace(/[?#].*$/, '').replace(/\/+$/, '')];
}

const esc = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function search(q: string, limit = 30): SearchHit[] {
  // A task's number (5, 任务 5, M-5) names one task: that one first, then what else has the number in it.
  const no = taskOfWords(q);
  if (no) {
    const t = db.prepare('SELECT id, title, state, updated_at FROM tasks WHERE id = ?').get(no) as { id: string; title: string; state: string; updated_at: string } | undefined;
    const rest = byWords(no.slice(2), limit).filter((h) => h.id !== no);
    return t ? [{ id: t.id, title: t.title, state: t.state as SearchHit['state'], updatedAt: t.updated_at, where: tr('search.number'), snippet: t.id }, ...rest].slice(0, limit) : rest;
  }
  return byWords(q, limit);
}

function byWords(q: string, limit: number): SearchHit[] {
  // A pasted URL is matched on its distinctive tail (a PR number, a Slack ts), so a link copied from anywhere hits.
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 6).flatMap(urlWords).filter((w) => w.length >= 2);
  if (!words.length) return [];
  let ids = null as Set<string> | null;
  const where = new Map<string, { src: string; text: string; word: string; main: boolean }>();
  for (const w of words) {
    const hit = new Set<string>();
    for (const [label, sql] of SOURCES) {
      const src = label();
      const main = sql === SOURCES[0][1];
      // One row per task and no limit on them; from the second word on, only the tasks that had the words before it.
      const rows = ids
        ? db.prepare(`SELECT task, t FROM (${sql}) WHERE task IN (SELECT value FROM json_each(?)) AND t LIKE ? ESCAPE '\\' GROUP BY task`).all(JSON.stringify([...ids]), esc(w))
        : db.prepare(`SELECT task, t FROM (${sql}) WHERE t LIKE ? ESCAPE '\\' GROUP BY task`).all(esc(w));
      for (const r of rows as { task: string; t: string }[]) {
        hit.add(r.task);
        if (!where.has(r.task) || (!where.get(r.task)!.main && main)) where.set(r.task, { src, text: r.t, word: w, main });
      }
    }
    ids = hit;
    if (!ids.size) return [];
  }
  const rows = db.prepare(`SELECT id, title, state, updated_at FROM tasks WHERE id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC LIMIT ?`)
    .all(JSON.stringify([...ids!]), limit) as { id: string; title: string; state: string; updated_at: string }[];
  return rows.map((r) => {
    const w = where.get(r.id)!;
    const i = w.text.toLowerCase().indexOf(w.word.toLowerCase());
    const snippet = (i > 40 ? '…' : '') + w.text.slice(Math.max(0, i - 40), i + w.word.length + 60).replace(/\s+/g, ' ') + '…';
    return { id: r.id, title: r.title, state: r.state as SearchHit['state'], updatedAt: r.updated_at, where: w.src, snippet };
  });
}
