import { definePlugin, type Handled, type LookResult, type Message, type PluginContext } from '@lazywhale/plugin-sdk';
import { newPart, plainOf } from './text.ts';

/*
 * QQ Mail and personal Gmail: mail that needs the user, read straight from the mailbox (app/server/src/core/mailbox.ts holds
 * the address and the code and does the reading; this only asks it). Both connectors work the same way:
 *   1. the inbox since the last look, headers only, and the user's own sent mail of the last three days;
 *   2. the rules below decide what counts: a mail to the user ("mail"), one that only copies them ("cc"), a new one in a
 *      conversation they wrote in ("reply"). Mail sent by a list or a program counts only in such a conversation;
 *   3. only of those that count the text is read.
 * A conversation is Gmail's own thread, or in QQ Mail the chain of answers. The first look is a baseline.
 */

type Id = 'qqmail' | 'mygmail';
export interface Mail { uid: number; id: string; at: number; from: string; name: string; to: string[]; cc: string[]; subject: string; refs: string[]; thread: string | null; auto: boolean }
export interface Look { me: string; inbox: Mail[]; full: boolean; sent: Mail[] }
export interface State {
  me: string; cursor: string;
  /** The conversations the user wrote in, and when they last did (ms). */
  threads: { [thread: string]: number };
  /** Of each mail seen: its conversation and when it came. */
  seen: { [id: string]: [thread: string, at: number] };
  /** The other addresses the user sends from. */
  mine: string[];
}
const KEEP_MS = 7 * 864e5, MAX_SEEN = 2000;
/** A mail up to this much older than the last look still counts: it may have arrived while that look ran. */
const OVERLAP_MS = 15 * 60_000;
/** Of how many mails one look reads the text, and how many it asks for at a time. */
const MAX_TEXTS = 60, TEXTS_AT_ONCE = 30;

const bare = (id: string) => id.replace(/^<|>$/g, '');
/** One spelling per mailbox: Gmail ignores dots and what follows a plus. */
export const same = (a: string) => { const m = /^([^@]+)@(gmail|googlemail)\.com$/.exec(a.trim().toLowerCase()); return m ? `${m[1]!.replace(/\+.*$/, '').replace(/\./g, '')}@gmail.com` : a.trim().toLowerCase(); };

/** Which mails of a look count, and what the user did themselves. `last`: null on the first look. */
export function pick(id: Id, got: Look, last: State | null, o: { ignore: RegExp[]; started: number }): { fresh: { mail: Mail; kind: 'mail' | 'cc' | 'reply'; thread: string }[]; handled: Handled[]; state: State } {
  const threads = { ...last?.threads }, seen = { ...last?.seen };
  const mine = new Set([same(got.me), ...(last?.mine ?? []), ...got.sent.map((m) => same(m.from)).filter(Boolean)]);
  const threadOf = (m: Mail): string => {
    if (m.thread) return m.thread;
    // An answer may name only the mail right before it: the conversation is the one that mail was in.
    const known = [...m.refs].reverse().map((r) => seen[bare(r)]?.[0]).find(Boolean);
    return known ?? bare(m.refs[0] ?? m.id);
  };
  const handled: Handled[] = [];
  const fresh: { mail: Mail; kind: 'mail' | 'cc' | 'reply'; thread: string }[] = [];
  // In the order they were written, so that an answer finds the conversation of what it answers.
  const all = [...got.sent.map((mail) => ({ mail, sent: true })), ...got.inbox.map((mail) => ({ mail, sent: false }))].sort((a, b) => a.mail.at - b.mail.at);
  for (const { mail, sent } of all) {
    const key = bare(mail.id), known = seen[key], thread = known?.[0] ?? threadOf(mail);
    seen[key] = [thread, mail.at];
    if (sent || mine.has(same(mail.from))) {
      threads[thread] = Math.max(threads[thread] ?? 0, mail.at);
      handled.push({ kind: 'mail', key: `${id}:${thread}`, at: new Date(mail.at).toISOString() });
      continue;
    }
    if (known || !mail.from || o.ignore.some((re) => re.test(mail.from))) continue;
    const inThread = threads[thread] !== undefined;
    if (mail.auto && !inThread) continue;
    const to = mail.to.some((a) => mine.has(same(a))), cc = mail.cc.some((a) => mine.has(same(a)));
    // Neither in To nor in Cc: it came to another address of this mailbox (QQ gives several), or as a blind copy.
    fresh.push({ mail, thread, kind: to ? 'mail' : inThread ? 'reply' : cc ? 'cc' : 'mail' });
  }
  const old = o.started - KEEP_MS;
  const newest = got.inbox.at(-1)?.at;
  // A full look left the newest out: the next one starts right where this one stopped.
  const cursor = got.full && newest ? Math.min(newest + OVERLAP_MS, o.started) : o.started;
  return {
    fresh, handled,
    state: {
      me: got.me, cursor: new Date(cursor).toISOString(), mine: [...mine].filter((a) => a !== same(got.me)).slice(0, 20),
      threads: Object.fromEntries(Object.entries(threads).filter(([, at]) => at >= old)),
      seen: Object.fromEntries(Object.entries(seen).filter(([, [, at]]) => at >= old).sort((a, b) => a[1][1] - b[1][1]).slice(-MAX_SEEN)),
    },
  };
}

const urlOf = (id: Id, me: string, m: Mail) => (id === 'mygmail' ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(me)}${m.thread ? `#all/${m.thread}` : ''}` : 'https://mail.qq.com/');

export async function look(ctx: PluginContext, id: Id, before: State | null, signal?: AbortSignal): Promise<LookResult> {
  const started = Date.now();
  const { address } = await ctx.apps.get<{ address: string }>(id, '/address', undefined, signal);
  // Another mailbox than last time starts anew.
  const last = before?.me === address ? before : null;
  const since = last ? Date.parse(last.cursor) - OVERLAP_MS : started - 864e5;
  const got = await ctx.apps.get<Look>(id, `/mail?since=${since}`, undefined, signal);
  const { fresh, handled, state } = pick(id, got, last, { started, ignore: ctx.config.get<string[]>('signals.gmailIgnoreFrom').map((x) => new RegExp(x, 'i')) });

  const texts = new Map<number, string>();
  // What the first look finds is only filed away: its text is not needed.
  const read = last ? fresh.slice(-MAX_TEXTS).map((f) => f.mail.uid) : [];
  for (let i = 0; i < read.length; i += TEXTS_AT_ONCE) {
    for (const t of await ctx.apps.get<{ uid: number; text: string; html: boolean }[]>(id, `/text?uids=${read.slice(i, i + TEXTS_AT_ONCE).join(',')}`, undefined, signal)) texts.set(t.uid, newPart(t.html ? plainOf(t.text) : t.text).slice(0, 1500));
  }
  const messages = fresh.map(({ mail, kind, thread }): Message => {
    const who = mail.name.trim() || mail.from, subject = mail.subject.trim() || ctx.l('（无主题）', '(no subject)');
    return {
      id: `${id}:${bare(mail.id)}`.slice(0, 500), kind,
      title: kind === 'mail' ? ctx.l(`${who} 给你发了邮件：${subject}`, `${who} emailed you: ${subject}`)
        : kind === 'cc' ? ctx.l(`${who} 的邮件抄送了你：${subject}`, `${who} copied you on: ${subject}`)
          : ctx.l(`${who} 在你参与的邮件中回复：${subject}`, `${who} replied in an email thread you are in: ${subject}`),
      text: texts.get(mail.uid) ?? '', url: urlOf(id, address, mail), author: who, at: new Date(mail.at).toISOString(), sourceKey: `${id}:${thread}`,
    };
  });
  return {
    messages, baseline: !last, handled, state,
    // Mail sent since the last look: an answer may follow soon.
    active: !!last && got.sent.some((m) => m.at > Date.parse(last.cursor)),
  };
}

export default definePlugin({
  activate(ctx) {
    for (const id of ['qqmail', 'mygmail'] as const) {
      ctx.connectors.provide(id, {
        test: async (signal) => ({ account: (await ctx.apps.get<{ address: string }>(id, '/me', undefined, signal)).address }),
        look: (from, signal) => look(ctx, id, from as State | null, signal),
      });
    }
  },
});
