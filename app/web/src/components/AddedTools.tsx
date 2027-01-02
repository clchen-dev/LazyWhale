// "Added by you" on the Connectors page (docs/CONNECTORS.md): tools the user adds by pasting a link, a command or
// JSON. Pasting only reads it; nothing starts before the button that says so. A key is typed in once and never shown.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LIVE_STATES, keysInCommand, type AddedServer, type ToolDraft, type ToolKey, type ToolSignIn } from '@ws/shared';
import { ApiError, api, errorText } from '../api';
import { tr } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { Switch } from './SettingsRow';
import { LocalRow } from './LocalTools';
import { composing } from '../lib/composing';

export const said = (e: unknown) => (e instanceof ApiError ? e.message : errorText(e));
export const Arrow = () => <svg className="capp-arrow" viewBox="0 0 24 24" width="1rem" height="1rem" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg>;
export const secret = { type: 'password', autoComplete: 'new-password', spellCheck: false, 'data-1p-ignore': true } as const;

/** What just came up under the button is in view. */
export const inView = (e: HTMLElement | null) => e?.scrollIntoView({ block: 'nearest' });

/** The way out to a service's own sign-in page, and the wait for the browser to come back from it. */
function SignIn({ to, onDone, onFail }: { to: ToolSignIn['signIn']; onDone: (id: string) => void; onFail: (text: string, detail: string | null) => void }) {
  const [went, setWent] = useState(false);
  const cb = useRef({ onDone, onFail });
  cb.current = { onDone, onFail };
  useEffect(() => {
    let over = false;
    const t = setInterval(() => {
      api.toolSignIn(to.key).then((r) => {
        if (over || r.state === 'waiting') return;
        over = true; clearInterval(t);
        if (r.state === 'ok') cb.current.onDone(r.server!); else cb.current.onFail(r.error ?? '', r.detail);
      }, () => { /* asked again */ });
    }, 1500);
    return () => { over = true; clearInterval(t); };
  }, [to.key]);
  return (
    <div className="toolsign" role="status" ref={inView}>
      <span>{went ? tr('addedTools.signInOnThe') : tr('addedTools.itWantsYouTo', { host: new URL(to.url).host })}</span>
      <a className={went ? 'btn' : 'btn you'} href={to.url} target="_blank" rel="noopener noreferrer" onClick={() => setWent(true)}>{went ? tr('addedTools.openItAgain') : tr('common.signIn')}</a>
    </div>
  );
}

function Draft({ from, onAdded }: { from: ToolDraft; onAdded: (id: string) => void }) {
  const [d, setD] = useState(from);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<{ text: string; detail: string | null } | null>(null);
  const [sign, setSign] = useState<ToolSignIn['signIn'] | null>(null);
  const run = async () => {
    setBusy(true); setBad(null);
    try { const r = await api.addTool(d); if ('signIn' in r) { setSign(r.signIn); setBusy(false); } else onAdded(r.id); } catch (e) { setBad({ text: said(e), detail: e instanceof ApiError && typeof e.data.detail === 'string' ? e.data.detail : null }); setBusy(false); }
  };
  const line = d.kind === 'http' ? d.url! : [d.command!, ...(d.args ?? [])].join(' ');
  return (
    <form className="tooldraft" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <div className="toolf">
        <label htmlFor={`tn-${from.name}`}>{tr('common.name')}</label>
        <input id={`tn-${from.name}`} className="input" value={d.name} maxLength={60} onChange={(e) => setD({ ...d, name: e.target.value })} />
        <span>{d.kind === 'http' ? tr('common.address') : tr('addedTools.command')}</span><code>{line}</code>
        {d.keys.map((k, i) => [
          <label key={`l${k.where}${k.name}`} htmlFor={`tk-${from.name}-${i}`}>{k.name}</label>,
          <input key={`i${k.where}${k.name}`} id={`tk-${from.name}-${i}`} className="input" {...secret} value={k.value ?? ''} placeholder={tr('common.pasteItHere')} onChange={(e) => setD({ ...d, keys: d.keys.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />,
        ])}
      </div>
      {d.keys.length > 0 && <p className="dim small">{tr('addedTools.theseAreKeptIn')}</p>}
      {keysInCommand(d).length > 0 && <p className="toolwarn">{tr('addedTools.otherAccountsCanSee', { keys: keysInCommand(d).join(tr('common.and')) })}</p>}
      {d.kind === 'stdio' && <p className="toolwarn">{tr('addedTools.thisCommandRunsSomeone')}</p>}
      {bad && <><p className="capp-test bad" role="alert" ref={inView}>{bad.text}</p>{bad.detail && <pre className="capp-raw">{bad.detail}</pre>}</>}
      {sign && <SignIn to={sign} onDone={onAdded} onFail={(text, detail) => { setSign(null); setBad({ text, detail }); }} />}
      {!sign && <div className="tooldo">
        <button type="submit" className="btn you" disabled={busy || !d.name.trim() || d.keys.some((k) => !k.value)}>
          {busy ? tr('addedTools.connectingTheFirstTime') : d.kind === 'stdio' ? tr('addedTools.runAndTest') : tr('addedTools.connectAndTest')}</button>
      </div>}
    </form>
  );
}

function Add({ onAdded, onClose }: { onAdded: (id: string) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<{ n: number; list: ToolDraft[] }>({ n: 0, list: [] });
  const [bad, setBad] = useState<string | null>(null);
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    if (!text.trim()) { setDrafts({ n: mine, list: [] }); setBad(null); return; }
    const t = setTimeout(() => {
      api.readTool(text).then((list) => { if (turn.current === mine) { setDrafts({ n: mine, list }); setBad(null); } },
        (e) => { if (turn.current === mine) { setDrafts({ n: mine, list: [] }); setBad(said(e)); } });
    }, 400);
    return () => clearTimeout(t);
  }, [text]);
  return (
    <div className="tooladd">
      <p><label htmlFor="tool-paste">{tr('addedTools.pasteALinkA')}</label></p>
      <textarea id="tool-paste" autoFocus spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder={'https://example.com/mcp\nnpx -y some-mcp\n{ "mcpServers": { … } }'} />
      {bad && <p className="capp-test bad" role="status">{bad}</p>}
      {drafts.list.map((d, i) => <Draft key={`${drafts.n}-${i}`} from={d} onAdded={(s) => { if (drafts.list.length > 1) setDrafts({ n: drafts.n, list: drafts.list.filter((_, j) => j !== i) }); onAdded(s); if (drafts.list.length < 2) onClose(); }} />)}
    </div>
  );
}

function KeyLine({ s, k, onDone }: { s: AddedServer; k: ToolKey; onDone: () => Promise<unknown> }) {
  const [v, setV] = useState<string | null>(null);
  const save = async () => { try { await api.setTool(s.id, { key: { ...k, value: v! } }); setV(null); toast(tr('addedTools.replaced')); await onDone(); } catch (e) { toast(said(e), true); } };
  return (
    <span className="toolkey"><code>{k.name}</code>
      {v === null ? <><span className="dim">{tr('common.inTheKeychain')}</span><button type="button" className="btn sm quiet" onClick={() => setV('')}>{tr('addedTools.replace')}</button></>
        : <><input className="input" {...secret} autoFocus aria-label={k.name} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (composing(e.nativeEvent)) return; if (e.key === 'Enter' && v) void save(); if (e.key === 'Escape') setV(null); }} />
          <button type="button" className="btn sm" disabled={!v} onClick={() => void save()}>{tr('common.save')}</button><button type="button" className="btn sm quiet" onClick={() => setV(null)}>{tr('common.cancel')}</button></>}
    </span>
  );
}

function ToolServer({ s, open, onOpen, reload }: { s: AddedServer; open: boolean; onOpen: () => void; reload: () => Promise<unknown> }) {
  const { data: snap } = useSnapshot();
  const [busy, setBusy] = useState<'test' | 'set' | null>(null);
  const [tested, setTested] = useState(false);
  const [sign, setSign] = useState<ToolSignIn['signIn'] | null>(null);
  const run = async (what: 'test' | 'set', f: () => Promise<unknown>) => { setBusy(what); try { await f(); } catch (e) { toast(said(e), true); } finally { await reload(); setBusy(null); } };
  const set = (c: Parameters<typeof api.setTool>[1]) => run('set', () => api.setTool(s.id, c));
  const free = s.tools.filter((t) => t.released).length, changed = s.tools.filter((t) => t.changed);
  const tasks = (snap?.tasks ?? []).filter((t) => LIVE_STATES.includes(t.state) || (s.scope !== 'all' && s.scope.includes(t.id)));
  const line = [tr('addedTools.toolOneOther', { n: s.tools.length }), free ? tr('addedTools.runOneOtherWithout', { free }) : tr('addedTools.alwaysAsksYou'), s.scope === 'all' ? null : tr('addedTools.forTaskOneOther', { n: s.scope.length })].filter(Boolean).join(' · ');
  const id = `tool-${s.id}`;
  return (
    <section className={`capp ${open ? 'open' : ''}`} aria-label={s.name}>
      <div className="capp-h">
        <button type="button" className="capp-main" aria-expanded={open} aria-controls={id} onClick={onOpen}>
          <i className={`conn-dot ${!s.on ? '' : s.error ? 'bad' : 'ok'}`} aria-hidden />
          <span className="capp-t">
            <span className="capp-n"><b>{s.name}</b>{!s.on ? <span className="chip off">{tr('common.off')}</span> : s.error ? <span className="chip bad">{tr('common.needsAttention')}</span> : null}</span>
            <span className="capp-s">{line}</span>
            {!open && s.error && <span className="capp-why bad">{s.error}</span>}
            {!open && !s.error && changed.length > 0 && <span className="capp-why">{tr('addedTools.changedAndAsksAgain', { changed: changed.map((t) => t.name).join(tr('common.and')) })}</span>}
          </span>
        </button>
        <button type="button" className="capp-go" tabIndex={-1} aria-hidden onClick={onOpen}><Arrow /></button>
      </div>
      {open && (
        <div className="capp-b" id={id}>
          {s.error && <p className="capp-full bad">{s.error}</p>}
          {s.detail && <pre className="capp-raw">{s.detail}</pre>}
          {sign ? <SignIn to={sign} onDone={() => { setSign(null); toast(tr('addedTools.signedIn')); void reload(); }} onFail={(text) => { setSign(null); toast(text, true); void reload(); }} />
            : s.signedOut && <p className="capp-full"><button type="button" className="btn you" disabled={busy !== null} onClick={() => void run('test', async () => { const r = await api.signInTool(s.id); if ('signIn' in r) setSign(r.signIn); })}>{tr('common.signInAgain')}</button></p>}
          <dl className="capp-d">
            <dt>{s.kind === 'http' ? tr('common.address') : tr('addedTools.command')}</dt><dd><code>{s.where}</code></dd>
            {s.keys.length > 0 && <><dt>{tr('addedTools.keys')}</dt><dd>{s.keys.map((k) => <KeyLine key={`${k.where}${k.name}`} s={s} k={k} onDone={reload} />)}</dd></>}
            {s.login && <><dt>{tr('addedTools.signIn')}</dt><dd>{s.signedOut ? tr('common.ranOut') : tr('addedTools.signedInInThe')}</dd></>}
            <dt>{tr('addedTools.whoGetsIt')}</dt>
            <dd>
              <select className="input" aria-label={tr('addedTools.whoGetsIt')} value={s.scope === 'all' ? 'all' : 'some'} disabled={busy !== null} onChange={(e) => void set({ scope: e.target.value === 'all' ? 'all' : [] })}>
                <option value="all">{tr('addedTools.allTasks')}</option><option value="some">{tr('addedTools.onlyChosenTasks')}</option>
              </select>
              {s.scope !== 'all' && <div className="toolpick">{tasks.length ? tasks.map((t) => {
                const has = s.scope.includes(t.id);
                return <label key={t.id}><input type="checkbox" checked={has} disabled={busy !== null} onChange={() => void set({ scope: has ? (s.scope as string[]).filter((x) => x !== t.id) : [...(s.scope as string[]), t.id] })} />{t.title}</label>;
              }) : <span className="dim">{tr('addedTools.noTaskIsOpen')}</span>}</div>}
            </dd>
          </dl>
          <div className="toollist">
            <div className="toollist-h"><span>{tr('common.tool')}</span><span>{tr('addedTools.runWithoutAskingMe')}</span></div>
            {s.tools.map((t) => (
              <div className="toolrow" key={t.name}>
                <span><b>{t.name}{t.saysReadOnly && <span className="chip off" title={tr('addedTools.itSaysSoItself')}>{tr('addedTools.saysReadOnly')}</span>}</b>
                  {t.description && <small title={t.description}>{t.description}</small>}
                  {t.changed && <small className="capp-why bad">{tr('addedTools.itsDescriptionOrParameters')}</small>}</span>
                <Switch on={t.released} disabled={busy !== null} label={tr('addedTools.runWithoutAsking', { name: t.name })} onFlip={(on) => void set({ release: { tool: t.name, on } })} />
              </div>
            ))}
          </div>
          {tested && !busy && !s.error && <p className="capp-test ok" role="status">{tr('addedTools.connectedItOffersTool', { n: s.tools.length })}</p>}
          <div className="capp-do">
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void run('test', async () => { setTested(false); await api.testTool(s.id); setTested(true); })}>{busy === 'test' ? tr('common.testing') : tr('common.test')}</button>
            <button type="button" className="btn sm" disabled={busy !== null} onClick={async () => { if (await confirmed(tr('addedTools.removeItsKeysAnd', { name: s.name }), { yes: tr('addedTools.remove'), bad: true })) void run('set', () => api.removeTool(s.id)); }}>{tr('addedTools.remove')}</button>
            <span className="grow" />
            <span className="capp-sw"><span>{tr('addedTools.offerToTasks')}</span><Switch on={s.on} disabled={busy !== null} label={tr('addedTools.offerToTasks2', { name: s.name })} onFlip={(on) => void set({ on })} /></span>
          </div>
        </div>
      )}
    </section>
  );
}

/** "Local tools" on the Connectors page: those LazyWhale sets up, then those the user added. `adding`: its form is open, on top of the page; `before`: the page's other groups, between the two. */
export function AddedTools({ adding, onClose, before }: { adding: boolean; onClose: () => void; before: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['tools'], queryFn: api.addedTools, refetchInterval: 60_000 });
  const own = useQuery({ queryKey: ['tools', 'local'], queryFn: api.localTools, refetchInterval: (x) => (x.state.data?.some((t) => t.state === 'installing' || t.state === 'step') ? 2000 : 60_000) });
  const [open, setOpen] = useState<string | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ['tools'] });
  const flip = (id: string) => setOpen(open === id ? null : id);
  return (
    <>
      {adding && <section className="plug-group">
        <h3 className="set-group-h">{tr('addedTools.addATool')}</h3>
        <p className="capps-intro">{tr('addedTools.tasksCanUseThe')}</p>
        <Add onClose={onClose} onAdded={(id) => { setOpen(id); void reload().then(() => { const s = qc.getQueryData<AddedServer[]>(['tools'])?.find((x) => x.id === id); if (s) toast(tr('addedTools.addedWithToolOne', { name: s.name, n: s.tools.length })); }); }} />
      </section>}
      {before}
      <section className="plug-group">
        <h3 className="set-group-h">{tr('localTools.title')}</h3>
        {!q.data ? <p className="empty-note">{q.error ? errorText(q.error) : tr('common.loading')}</p>
          : <div className="capps-list">
            {own.data?.map((t) => <LocalRow key={t.id} t={t} open={open === t.id} onOpen={() => flip(t.id)} />)}
            {q.data.map((s) => <ToolServer key={s.id} s={s} open={open === s.id} onOpen={() => flip(s.id)} reload={reload} />)}
          </div>}
        {q.data?.length === 0 && <p className="dim small">{tr('addedTools.noneYetAddAt')}</p>}
      </section>
    </>
  );
}
