import { createServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

/*
 * A small mail server for tests: enough IMAP for core/mailbox.ts, on 127.0.0.1 and without encryption. It holds what a
 * test puts in, and writes down every command, so that a test can see that nothing but reading was asked for.
 */
export type Who = [name: string, address: string];
export interface FakeMail {
  uid: number; at: number; from: Who; to?: Who[]; cc?: Who[]; subject?: string; id: string; refs?: string[]; inReplyTo?: string;
  /** More header lines, as they are written. */
  headers?: string[]; text?: string; html?: string; charset?: string; bytes?: Buffer;
  /** Gmail: the conversation's number, and the inbox tab. */
  thread?: string; tab?: 'promotions' | 'social' | 'forums' | 'updates';
}
export interface FakeBox { address: string; code: string; gmail?: boolean; folders: { [name: string]: { flags: string; mails: FakeMail[] } } }

const q = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`;
const word = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? q(s) : q(`=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`));
const people = (l: Who[] | undefined) => (l?.length ? `(${l.map(([n, a]) => { const [u, h] = a.split('@') as [string, string]; return `(${n ? word(n) : 'NIL'} NIL ${q(u)} ${q(h)})`; }).join('')})` : 'NIL');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');
const stamp = (at: number) => { const d = new Date(at); return `${two(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`; };
const parts = (m: FakeMail) => [...(m.bytes || m.text !== undefined ? [{ sub: 'PLAIN', body: m.bytes ?? Buffer.from(m.text!) }] : []), ...(m.html !== undefined ? [{ sub: 'HTML', body: Buffer.from(m.html) }] : [])];
const b64 = (b: Buffer) => b.toString('base64').replace(/.{76}/g, '$&\r\n');
const structure = (m: FakeMail) => {
  const all = parts(m).map((p) => `("TEXT" "${p.sub}" ("CHARSET" ${q(m.charset ?? 'utf-8')}) NIL NIL "BASE64" ${b64(p.body).length} 1 NIL NIL NIL NIL)`);
  return all.length === 1 ? all[0]! : `(${all.join('')} "ALTERNATIVE" ("BOUNDARY" "x") NIL NIL NIL)`;
};
const headerLines = (m: FakeMail, names: string[]) => [...(m.refs?.length ? [`References: ${m.refs.join('\r\n ')}`] : []), ...(m.headers ?? [])].filter((h) => names.includes(h.split(':')[0]!.toLowerCase())).join('\r\n');

export async function fakeImap(boxes: FakeBox[]) {
  const log: string[] = [];
  let conns = 0, signIns = 0;
  const open = new Set<Socket>();
  const server = createServer((s) => {
    conns++; open.add(s); s.on('close', () => open.delete(s)); s.on('error', () => undefined);
    let box: FakeBox | null = null, folder: FakeMail[] = [], buf = '', plain: string | null = null;
    const say = (l: string) => s.write(`${l}\r\n`);
    // The features QQ Mail names, and the one Gmail adds.
    const caps = () => `CAPABILITY IMAP4rev1 ID AUTH=PLAIN AUTH=LOGIN NAMESPACE${boxes.some((b) => b.gmail) ? ' X-GM-EXT-1 SPECIAL-USE' : ''}`;
    say('* OK ready');
    const run = (line: string) => {
      if (plain !== null) {
        const [, user, pass] = Buffer.from(line, 'base64').toString().split('\0');
        const tag = plain; plain = null; signIns++;
        box = boxes.find((b) => b.address === user && b.code === pass) ?? null;
        return say(box ? `${tag} OK signed in` : `${tag} NO [AUTHENTICATIONFAILED] Login fail. Password is incorrect`);
      }
      const [, tag, uid, name, rest] = /^(\S+) (UID )?(\S+) ?(.*)$/i.exec(line) as unknown as [string, string, string | undefined, string, string];
      const cmd = name.toUpperCase();
      log.push(`${uid ? 'UID ' : ''}${cmd} ${rest}`.trim());
      const ok = () => say(`${tag} OK done`);
      if (cmd === 'CAPABILITY') { say(`* ${caps()}`); return ok(); }
      if (cmd === 'ID') { say('* ID NIL'); return ok(); }
      if (cmd === 'AUTHENTICATE') { plain = tag; return say('+ '); }
      if (cmd === 'LOGOUT') { say('* BYE'); ok(); return s.end(); }
      if (!box) return say(`${tag} BAD sign in first`);
      if (cmd === 'NAMESPACE') { say('* NAMESPACE (("" "/")) NIL NIL'); return ok(); }
      if (cmd === 'LIST' || cmd === 'LSUB') { if (/^"" ""/.test(rest)) say(`* ${cmd} (\\Noselect) "/" ""`); else for (const [n, f] of Object.entries(box.folders)) say(`* ${cmd} (${f.flags}) "/" ${q(n)}`); return ok(); }
      if (cmd === 'EXAMINE' || cmd === 'SELECT') {
        const f = box.folders[rest.replace(/^"|"$/g, '')];
        if (!f) return say(`${tag} NO no such folder`);
        folder = f.mails;
        say(`* ${folder.length} EXISTS`); say('* FLAGS (\\Seen)'); say('* OK [UIDVALIDITY 1] ok'); say(`* OK [UIDNEXT ${Math.max(0, ...folder.map((m) => m.uid)) + 1}] ok`);
        return say(`${tag} OK [READ-ONLY] done`);
      }
      if (cmd === 'SEARCH') {
        const since = /SINCE (\d+)-(\w+)-(\d+)/i.exec(rest), raw = /X-GM-RAW (?:"([^"]*)"|(\S+))/i.exec(rest)?.slice(1).find(Boolean);
        const from = since ? Date.UTC(Number(since[3]), MONTHS.indexOf(since[2]!), Number(since[1])) : 0;
        const tab = (m: FakeMail) => (!raw ? true : raw.startsWith('-') ? !m.tab || !raw.includes(`-category:${m.tab}`) : raw === `category:${m.tab}`);
        const got = folder.filter((m) => m.at >= from && tab(m)).map((m) => m.uid);
        say(`* SEARCH${got.map((n) => ` ${n}`).join('')}`); return ok();
      }
      if (cmd === 'FETCH') {
        const [set, ...w] = rest.split(' '), what = w.join(' ').toUpperCase();
        const spans = set!.split(',').map((x) => x.split(':').map(Number) as [number, number?]);
        folder.forEach((m, i) => {
          if (!spans.some(([a, b]) => m.uid >= a && m.uid <= (b ?? a))) return;
          const out: string[] = [`UID ${m.uid}`];
          if (what.includes('INTERNALDATE')) out.push(`INTERNALDATE "${stamp(m.at)}"`);
          if (what.includes('ENVELOPE')) out.push(`ENVELOPE (${q(new Date(m.at).toUTCString())} ${m.subject ? word(m.subject) : 'NIL'} ${people([m.from])} ${people([m.from])} ${people([m.from])} ${people(m.to)} ${people(m.cc)} NIL ${m.inReplyTo ? q(m.inReplyTo) : 'NIL'} ${q(m.id)})`);
          if (what.includes('BODYSTRUCTURE')) out.push(`BODYSTRUCTURE ${structure(m)}`);
          if (what.includes('X-GM-THRID') && m.thread) out.push(`X-GM-THRID ${m.thread}`);
          const lit = (label: string, text: string) => out.push(`${label} {${Buffer.byteLength(text)}}\r\n${text}`);
          const names = /HEADER\.FIELDS \(([^)]*)\)/.exec(what)?.[1];
          if (names) lit(`BODY[HEADER.FIELDS (${names})]`, `${headerLines(m, names.toLowerCase().replace(/"/g, '').split(' '))}\r\n\r\n`);
          for (const [, n, mime, from, len] of what.replace(/\[TEXT\]/g, '[1]').replace(/\[HEADER\]/g, '[1.MIME]').matchAll(/BODY\.PEEK\[(\d+)(\.MIME)?\](?:<(\d+)\.(\d+)>)?/g)) {
            const p = parts(m)[Number(n) - 1]; if (!p) continue;
            // A mail of one part is asked for as HEADER and TEXT.
            const label = what.includes('BODY.PEEK[TEXT]') ? (mime ? 'HEADER' : 'TEXT') : `${n}${mime ?? ''}`;
            if (mime) lit(`BODY[${label}]`, `Content-Type: text/${p.sub.toLowerCase()}; charset=${m.charset ?? 'utf-8'}\r\nContent-Transfer-Encoding: base64\r\n\r\n`);
            else { const all = b64(p.body); if (from === undefined) lit(`BODY[${label}]`, all); else lit(`BODY[${label}]<${from}>`, all.slice(Number(from), Number(from) + Number(len))); }
          }
          say(`* ${i + 1} FETCH (${out.join(' ')})`);
        });
        return ok();
      }
      return ['NOOP', 'CLOSE', 'UNSELECT'].includes(cmd) ? ok() : say(`${tag} BAD unknown command ${cmd}`);
    };
    s.on('data', (d) => { buf += d.toString('utf8'); for (;;) { const i = buf.indexOf('\r\n'); if (i < 0) return; const l = buf.slice(0, i); buf = buf.slice(i + 2); run(l); } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as AddressInfo).port, log, get conns() { return conns; }, get signIns() { return signIns; }, close: () => { open.forEach((s) => s.destroy()); server.close(); } };
}
