import type { FetchMessageObject, ImapFlow, MessageStructureObject } from 'imapflow';
import { kv } from '../db.ts';
import { L } from '../i18n.ts';
import { keychain } from './addedTools.ts';

/*
 * The mailboxes LazyWhale reads itself, over IMAP: QQ Mail and personal Gmail. The user gives the
 * address and a code made for this at the mail service (not the account's password); the code is kept in the Keychain and
 * never leaves this file. Every folder is opened read only, so nothing is marked as read, moved, sent or deleted.
 * What counts as a message for the user is decided by the plugin (plugins/mail); this only fetches.
 */

export type BoxId = 'qqmail' | 'mygmail';
interface Box { host: string; port: number; secure: boolean; name: () => string; code: () => string; address: (typed: string) => string }

/** Where each one is. A test points them at its own server. */
export const BOXES: Record<BoxId, Box> = {
  qqmail: {
    host: 'imap.qq.com', port: 993, secure: true, name: () => L('QQ 邮箱', 'QQ Mail'), code: () => L('授权码', 'authorization code'),
    address: (typed) => {
      const a = /^\d{5,12}$/.test(typed) ? `${typed}@qq.com` : typed;
      if (!/^[^\s@]+@((vip\.)?qq|foxmail)\.com$/.test(a)) throw new Error(L('这不是 QQ 邮箱地址：请填写 QQ 号，或 @qq.com、@vip.qq.com、@foxmail.com 的地址。', 'This is not a QQ Mail address: give the QQ number, or an address at @qq.com, @vip.qq.com or @foxmail.com.'));
      return a;
    },
  },
  mygmail: {
    host: 'imap.gmail.com', port: 993, secure: true, name: () => L('个人 Gmail', 'Personal Gmail'), code: () => L('应用专用密码', 'app password'),
    address: (typed) => {
      if (!/^[^\s@]+@(gmail|googlemail)\.com$/.test(typed)) throw new Error(L('这里只能连接 @gmail.com 的个人邮箱。公司或学校的 Gmail 请使用上面的「Gmail」，通过 Claude 连接。', 'Only a personal @gmail.com mailbox can be connected here. For a company or school Gmail use the row “Gmail”, which goes through Claude.'));
      return typed;
    },
  },
};
export const isBox = (id: string): id is BoxId => Object.hasOwn(BOXES, id);

interface Kept { address: string; /** Looks in a row in which the service refused the code. */ refused?: number }
const KEY = (id: BoxId) => `mail.${id}`;
const kept = (id: BoxId) => kv.get<Kept | null>(KEY(id)) ?? null;
/** The connected address, or null. */
export const boxAddress = (id: BoxId): string | null => kept(id)?.address ?? null;
const account = (id: BoxId) => `mail:${id}`;
/** After this many refusals in a row LazyWhale stops asking by itself: a service may lock an account that keeps failing. */
const MAX_REFUSED = 3;

const refusedText = (id: BoxId) => {
  const b = BOXES[id];
  return id === 'qqmail'
    ? L(`${b.name()}没有接受这个授权码。请确认 IMAP 服务已开启，再生成一个新的授权码填写（修改 QQ 密码后，旧授权码会失效）。`, 'QQ Mail did not accept this authorization code. Check that its IMAP service is on, then make a new code and put it in here (an old one stops working when the QQ password changes).')
    : L('Google 没有接受这个应用专用密码。请重新生成一个填写（修改 Google 密码后，旧的会失效）。', 'Google did not accept this app password. Make a new one and put it in here (an old one stops working when the Google password changes).');
};
class Refused extends Error {}

/** Opens the mailbox, runs `f`, and closes it again, whatever happens. */
async function withBox<T>(id: BoxId, address: string, code: string, signal: AbortSignal, f: (c: ImapFlow) => Promise<T>): Promise<T> {
  const b = BOXES[id];
  signal.throwIfAborted();
  // Loaded at the first use: most of the time nobody has a mailbox here.
  const { ImapFlow } = await import('imapflow');
  const c = new ImapFlow({
    host: b.host, port: b.port, secure: b.secure, auth: { user: address, pass: code }, logger: false, disableAutoIdle: true,
    clientInfo: { name: 'LazyWhale' }, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000,
  });
  // A dropped line also fails the call that was waiting on it; without a listener it would end the server.
  c.on('error', () => undefined);
  const stop = () => c.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    await c.connect();
    const got = await f(c);
    await c.logout().catch(() => undefined);
    return got;
  } catch (e) {
    if (signal.aborted) throw signal.reason;
    const x = e as Error & { authenticationFailed?: boolean; code?: string; responseText?: string };
    if (x.authenticationFailed) throw new Refused(refusedText(id));
    if (/^(E[A-Z]+|CONNECT_TIMEOUT|GREETING_TIMEOUT|NoConnection)$/.test(x.code ?? '')) throw new Error(L(`无法连接 ${b.host}：请检查网络（${x.code}）`, `Cannot reach ${b.host}: check the network (${x.code})`));
    throw new Error(`${b.name()}: ${x.responseText || x.message}`);
  } finally {
    signal.removeEventListener('abort', stop);
    c.close();
  }
}

// ---------- connecting ----------

/** Signs in once to see that it works, and only then keeps the address and the code. Answers whether it is another mailbox than before. */
export async function connectBox(id: BoxId, typedAddress: string, typedCode: string, signal = AbortSignal.timeout(45_000)): Promise<{ address: string; changed: boolean }> {
  const b = BOXES[id];
  const typed = typedAddress.trim().toLowerCase();
  if (!typed) throw new Error(L('请先填写邮箱地址。', 'Give the mail address first.'));
  const address = b.address(typed);
  // Both services show the code in groups of four.
  const code = typedCode.replace(/\s+/g, '');
  if (!/^[\x21-\x7e]{8,200}$/.test(code)) throw new Error(L(`${b.code()}不正确：它是一串字母，请从邮箱的设置中复制。`, `The ${b.code()} does not look right: it is a row of letters, copied from the mail service's settings.`));
  await withBox(id, address, code, signal, async (c) => { await c.mailboxOpen('INBOX', { readOnly: true }); });
  const before = boxAddress(id);
  await keychain.set(account(id), code);
  kv.set(KEY(id), { address } satisfies Kept);
  return { address, changed: before !== address };
}
/** Forgets the address and the code. */
export async function disconnectBox(id: BoxId): Promise<void> {
  kv.set(KEY(id), null);
  await keychain.remove(account(id));
}

// ---------- reading ----------

/** One mail, without its text. `at`: when it arrived, ms. */
export interface BoxMail {
  uid: number; id: string; at: number; from: string; name: string; to: string[]; cc: string[]; subject: string;
  /** The mails it answers, oldest first. */
  refs: string[];
  /** Gmail's own id of the conversation, as its web page writes it; null elsewhere. */
  thread: string | null;
  /** A list, a newsletter or a program sent it. */
  auto: boolean;
}
export interface BoxLook { me: string; inbox: BoxMail[]; /** There was more than one look takes: the newest were left out. */ full: boolean; sent: BoxMail[] }

const MAX_INBOX = 400, MAX_SENT = 200, SENT_DAYS = 3, MAX_TEXTS = 30, MAX_TEXT_BYTES = 80_000;
const HEADERS = ['references', 'list-unsubscribe', 'list-id', 'auto-submitted', 'precedence'];
const NOT_PERSONAL = '-category:promotions -category:social -category:forums';

/** The header lines, unfolded, by lower-case name. */
function headersOf(raw: Buffer | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of (raw?.toString('utf8') ?? '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
  }
  return out;
}
const ids = (s: string | undefined) => s?.match(/<[^<>\s]+>/g) ?? [];
const automatic = (h: Map<string, string>) => h.has('list-unsubscribe') || h.has('list-id') || /^(bulk|list|junk)\b/i.test(h.get('precedence') ?? '') || /^auto-/i.test(h.get('auto-submitted') ?? '');
const when = (m: FetchMessageObject) => new Date(m.internalDate ?? m.envelope?.date ?? NaN).getTime();

function mailOf(m: FetchMessageObject, auto: Set<number>): BoxMail | null {
  const e = m.envelope, h = headersOf(m.headers), at = when(m);
  if (!e || !Number.isFinite(at)) return null;
  const list = (x: typeof e.to) => (x ?? []).map((a) => (a.address ?? '').toLowerCase()).filter(Boolean);
  const from = e.from?.[0];
  const refs = [...new Set([...ids(h.get('references')), ...ids(e.inReplyTo)])];
  return {
    // A mail without an id of its own still needs one that stays the same.
    uid: m.uid, id: ids(e.messageId)[0] ?? `<${at}.${m.uid}@no-id>`, at, from: (from?.address ?? '').toLowerCase(), name: from?.name ?? '', to: list(e.to), cc: list(e.cc), subject: e.subject ?? '',
    refs: refs.slice(-50), thread: m.threadId && /^\d+$/.test(m.threadId) ? BigInt(m.threadId).toString(16) : null, auto: auto.has(m.uid) || automatic(h),
  };
}

/** The mails of the open folder since a time, oldest first, and whether some were left out. */
async function mailsSince(c: ImapFlow, since: number, max: number, keep: 'oldest' | 'newest', gmraw?: string): Promise<{ mails: BoxMail[]; full: boolean }> {
  // The search goes by whole days, in the server's own time zone: a day more, then by the minute here.
  const day = new Date(since - 864e5);
  const find = async (raw?: string) => (await c.search({ since: day, ...(raw ? { gmraw: raw } : {}) }, { uid: true })) || [];
  const found = await find(gmraw);
  if (!found.length) return { mails: [], full: false };
  const auto = new Set(gmraw ? await find('category:updates') : []);
  const times: { uid: number; at: number }[] = [];
  for await (const m of c.fetch(found, { internalDate: true }, { uid: true })) times.push({ uid: m.uid, at: when(m) });
  const inSpan = times.filter((x) => x.at >= since).sort((a, b) => a.at - b.at || a.uid - b.uid);
  const take = keep === 'oldest' ? inSpan.slice(0, max) : inSpan.slice(-max);
  const mails: BoxMail[] = [];
  if (take.length) for await (const m of c.fetch(take.map((x) => x.uid), { envelope: true, internalDate: true, threadId: true, headers: HEADERS }, { uid: true })) { const x = mailOf(m, auto); if (x) mails.push(x); }
  return { mails: mails.sort((a, b) => a.at - b.at || a.uid - b.uid), full: inSpan.length > take.length };
}

async function look(c: ImapFlow, id: BoxId, me: string, since: number): Promise<BoxLook> {
  await c.mailboxOpen('INBOX', { readOnly: true });
  const inbox = await mailsSince(c, since, MAX_INBOX, 'oldest', id === 'mygmail' ? NOT_PERSONAL : undefined);
  const folder = (await c.list()).find((f) => f.specialUse === '\\Sent');
  let sent: BoxMail[] = [];
  if (folder) { await c.mailboxOpen(folder.path, { readOnly: true }); sent = (await mailsSince(c, Date.now() - SENT_DAYS * 864e5, MAX_SENT, 'newest')).mails; }
  return { me, inbox: inbox.mails, full: inbox.full, sent };
}

/** The part that holds what the sender wrote: plain text when there is one, else HTML; never an attached file. */
function textPart(s: MessageStructureObject | undefined): { part: string; html: boolean } | null {
  const all: MessageStructureObject[] = [];
  const walk = (n: MessageStructureObject) => { if (n.disposition === 'attachment' || n.type === 'message/rfc822') return; if (n.childNodes) n.childNodes.forEach(walk); else all.push(n); };
  if (s) walk(s);
  const n = all.find((x) => x.type === 'text/plain') ?? all.find((x) => x.type === 'text/html');
  return n ? { part: n.part ?? '1', html: n.type === 'text/html' } : null;
}
export interface BoxText { uid: number; text: string; html: boolean }
async function texts(c: ImapFlow, uids: number[]): Promise<BoxText[]> {
  await c.mailboxOpen('INBOX', { readOnly: true });
  const parts: { uid: number; at: { part: string; html: boolean } }[] = [];
  for await (const m of c.fetch(uids, { bodyStructure: true }, { uid: true })) { const at = textPart(m.bodyStructure); if (at) parts.push({ uid: m.uid, at }); }
  const out: BoxText[] = [];
  for (const { uid, at } of parts) {
    const got = await c.download(String(uid), at.part, { uid: true, maxBytes: MAX_TEXT_BYTES });
    if (!got.content) continue;
    const all: Buffer[] = [];
    for await (const x of got.content) all.push(x as Buffer);
    out.push({ uid, text: Buffer.concat(all).toString('utf8'), html: at.html });
  }
  return out;
}

/** What the plugin may ask (core/appReads.ts): /address (known here), /me (signs in, always), /mail?since=<ms>, /text?uids=<uid,…>. */
export async function readBox(id: BoxId, path: string, signal: AbortSignal): Promise<unknown> {
  const b = BOXES[id], k = kept(id), u = new URL(path, 'https://box.invalid');
  if (!k) throw new Error(L(`${b.name()}尚未连接`, `${b.name()} is not connected yet`));
  if (u.pathname === '/address') return { address: k.address };
  // Only the user's own Test tries a refused code again.
  if (u.pathname !== '/me' && (k.refused ?? 0) >= MAX_REFUSED) throw new Error(refusedText(id));
  const code = await keychain.get(account(id));
  if (!code) throw new Error(L(`钥匙串中没有${b.name()}的${b.code()}，请重新填写。`, `The Keychain has no ${b.code()} for ${b.name()}: put it in again.`));
  // Only while it is still the same mailbox: the user may have replaced or removed it meanwhile.
  const note = (refused: number) => { const now = kept(id); if (now?.address === k.address && (now.refused ?? 0) !== refused) kv.set(KEY(id), { address: now.address, ...(refused ? { refused } : {}) } satisfies Kept); };
  try {
    const got = await withBox(id, k.address, code, signal, async (c): Promise<unknown> => {
      if (u.pathname === '/mail') {
        const since = Number(u.searchParams.get('since'));
        if (!Number.isFinite(since) || since <= 0) throw new Error('since is needed');
        return look(c, id, k.address, since);
      }
      if (u.pathname === '/text') {
        const uids = (u.searchParams.get('uids') ?? '').split(',').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, MAX_TEXTS);
        return uids.length ? texts(c, uids) : [];
      }
      return { address: k.address };
    });
    note(0);
    return got;
  } catch (e) {
    if (e instanceof Refused) note((kept(id)?.refused ?? 0) + 1);
    throw e;
  }
}
