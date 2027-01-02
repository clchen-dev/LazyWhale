// "API" on Settings → Models (docs/MODEL-ACCESS.md): models used with a key, of a provider LazyWhale knows or at any
// address. One is added only after a test went through. The key is typed in once and never shown again.
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiDraft, ApiFormat, ApiSpend, ModelApi, ModelApis as Apis } from '@ws/shared';
import { ApiError, api, errorText } from '../api';
import { tr, pick, locale } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { toast } from '../store';
import { compact } from './AgentUsage';
import { Arrow, inView, said, secret } from './AddedTools';
import { composing } from '../lib/composing';

const KEY = ['model-apis'];
const FORMATS: [ApiFormat, string][] = [['chat', 'OpenAI Chat Completions'], ['responses', 'OpenAI Responses'], ['messages', 'Anthropic Messages']];
const formatName = (f: ApiFormat) => FORMATS.find(([id]) => id === f)![1];
const money = (n: number, currency = 'USD') => new Intl.NumberFormat(locale(), { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(n);
const dollars = (n: number) => (n > 0 && n < 0.01 ? tr('modelApis.under001') : money(n));

interface Bad { text: string; detail: string | null; field: string | null }
const badOf = (e: unknown): Bad => {
  const d = e instanceof ApiError ? e.data : {};
  return { text: said(e), detail: typeof d.detail === 'string' ? d.detail : null, field: typeof d.field === 'string' ? d.field : null };
};
const Trouble = ({ bad }: { bad: Bad }) => <><p className="capp-test bad" role="alert" ref={inView}>{bad.text}</p>{bad.detail && <pre className="capp-raw">{bad.detail}</pre>}</>;

/** "12 calls · 34K tokens · $0.02 (estimate)"; a cost nobody knows is said to be unknown. */
function spent(s: ApiSpend, local: boolean): string {
  if (!s.calls) return tr('modelApis.notUsedYet');
  const cost = s.said + s.worked;
  return [tr('modelApis.callOneOther', { calls: s.calls }) + (s.failed ? tr('modelApis.failed', { failed: s.failed }) : ''),
    tr('modelApis.tokens', { tokens: compact(s.tokens) }),
    local ? null : cost > 0 ? dollars(cost) + (s.worked > 0 ? tr('modelApis.estimate') : '') : null,
    s.unknown ? tr('modelApis.costNotKnownFor', { unknown: s.unknown }) : null].filter(Boolean).join(' · ');
}

/** `start`: the provider that is chosen already (the setup guide). */
export function AddApi({ providers, start = '', onAdded }: { providers: Apis['providers']; start?: string; onAdded: (a: ModelApi) => void }) {
  const [d, setD] = useState<ApiDraft>({ provider: start, site: providers.find((p) => p.id === start)?.sites[0]?.id, format: 'chat' });
  // Undefined: not asked yet. Null: it has no list, so the name is typed.
  const [models, setModels] = useState<string[] | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<Bad | null>(null);
  const p = providers.find((x) => x.id === d.provider), custom = d.provider === 'custom';
  /** What the model list was read with changed: it is read again. */
  const from = (c: Partial<ApiDraft>) => { setD({ ...d, ...c, model: '' }); setModels(undefined); setBad(null); };
  const run = async () => {
    setBusy(true); setBad(null);
    try {
      const r = await api.addModelApi(models === undefined ? { ...d, model: '' } : d);
      if ('id' in r) onAdded(r); else setModels(r.models);
    } catch (e) { setBad(badOf(e)); } finally { setBusy(false); }
  };
  const marked = (f: string) => (bad?.field === f ? { 'aria-invalid': true } : {});
  const ready = custom ? !!d.url?.trim() : p && (p.local || !!d.key?.trim());
  return (
    <form className="tooladd" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <div className="toolf">
        <label htmlFor="api-p">{tr('modelApis.provider')}</label>
        <select id="api-p" className="input" autoFocus value={d.provider} disabled={busy} onChange={(e) => { const x = providers.find((y) => y.id === e.target.value); from({ provider: e.target.value, site: x?.sites[0]?.id, key: '' }); }}>
          <option value="" disabled>{tr('modelApis.chooseOne')}</option>
          {providers.filter((x) => !x.local).map((x) => <option key={x.id} value={x.id}>{pick(x.title)}</option>)}
          <optgroup label={tr('modelApis.onThisMac')}>{providers.filter((x) => x.local).map((x) => <option key={x.id} value={x.id}>{pick(x.title)}</option>)}</optgroup>
          <optgroup label={tr('verb.other')}><option value="custom">{tr('modelApis.anotherAddress')}</option></optgroup>
        </select>
        {p && p.sites.length > 1 && <><label htmlFor="api-s">{tr('modelApis.region')}</label>
          <select id="api-s" className="input" value={d.site} disabled={busy} onChange={(e) => from({ site: e.target.value })}>{p.sites.map((s) => <option key={s.id} value={s.id}>{pick(s.title)}</option>)}</select></>}
        {custom && <>
          <label htmlFor="api-n">{tr('common.name')}</label>
          <input id="api-n" className="input" maxLength={60} value={d.name ?? ''} disabled={busy} placeholder={tr('modelApis.optional')} onChange={(e) => setD({ ...d, name: e.target.value })} />
          <label htmlFor="api-u">{tr('common.address')}</label>
          <input id="api-u" className="input" spellCheck={false} autoComplete="off" value={d.url ?? ''} disabled={busy} {...marked('url')} placeholder="https://example.com/v1" onChange={(e) => from({ url: e.target.value })} />
          <label htmlFor="api-f">{tr('modelApis.format')}</label>
          <select id="api-f" className="input" value={d.format} disabled={busy} onChange={(e) => from({ format: e.target.value as ApiFormat })}>{FORMATS.map(([id, t]) => <option key={id} value={id}>{t}</option>)}</select>
        </>}
        {(custom || (p && !p.local)) && <>
          <label htmlFor="api-k">API key</label>
          <input id="api-k" className="input" {...secret} value={d.key ?? ''} disabled={busy} {...marked('key')} placeholder={custom ? tr('modelApis.leaveEmptyIfIt') : tr('common.pasteItHere')} onChange={(e) => from({ key: e.target.value })} />
        </>}
        {models !== undefined && <>
          <label htmlFor="api-m">{tr('common.model')}</label>
          <input id="api-m" className="input" autoFocus list="api-ms" spellCheck={false} autoComplete="off" value={d.model ?? ''} disabled={busy} {...marked('model')}
            placeholder={models?.length ? tr('modelApis.pickOneOfOr', { n: models.length }) : tr('modelApis.typeItsName')} onChange={(e) => { setD({ ...d, model: e.target.value }); setBad(null); }} />
          <datalist id="api-ms">{(models ?? []).map((m) => <option key={m} value={m} />)}</datalist>
        </>}
      </div>
      {(custom || (p && !p.local)) && <p className="dim small">{tr('modelApis.theKeyIsKept')}{p?.keyPage && <> <a href={p.keyPage} target="_blank" rel="noopener noreferrer">{tr('modelApis.getAKey')}</a></>}</p>}
      {models !== undefined && <p className="dim small">{models === null && tr('modelApis.itDoesNotList')}{tr('modelApis.theTestSendsOne')}</p>}
      {bad && <Trouble bad={bad} />}
      <div className="tooldo">
        <button type="submit" className="btn you" disabled={busy || !ready || (models !== undefined && !d.model?.trim())}>
          {models === undefined ? (busy ? tr('modelApis.connecting') : tr('common.connect')) : busy ? tr('modelApis.testing') : tr('modelApis.testAndAdd')}</button>
      </div>
    </form>
  );
}

/** A value with a button that turns it into a box; kept only when the server took it. */
function Change({ label, shown, isKey, value, list, save }: { label: string; shown: ReactNode; isKey?: boolean; value?: string; list?: string[] | null; save: (v: string) => Promise<unknown> }) {
  const [v, setV] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<Bad | null>(null);
  const close = () => { setV(null); setBad(null); };
  const go = async () => { setBusy(true); setBad(null); try { await save(v!.trim()); close(); } catch (e) { setBad(badOf(e)); } finally { setBusy(false); } };
  if (v === null) return <span className="toolkey">{shown}<button type="button" className="btn sm quiet" aria-label={tr('modelApis.change', { label })} onClick={() => setV(value ?? '')}>{tr('common.change')}</button></span>;
  return (
    <>
      <span className="toolkey">
        <input className="input" autoFocus {...(isKey ? secret : { spellCheck: false, autoComplete: 'off', list: 'api-of' })} aria-label={label} value={v} disabled={busy} onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (composing(e.nativeEvent)) return; if (e.key === 'Enter' && v.trim()) void go(); if (e.key === 'Escape') close(); }} />
        <button type="button" className="btn sm" disabled={busy || !v.trim()} onClick={() => void go()}>{busy ? tr('modelApis.testing') : tr('modelApis.testAndSave')}</button>
        <button type="button" className="btn sm quiet" disabled={busy} onClick={close}>{tr('common.cancel')}</button>
      </span>
      {!isKey && <datalist id="api-of">{(list ?? []).map((m) => <option key={m} value={m} />)}</datalist>}
      {bad && <Trouble bad={bad} />}
    </>
  );
}

function OneApi({ a, provider, pricesAt, open, onOpen, reload }: { a: ModelApi; provider: Apis['providers'][number] | undefined; pricesAt: string; open: boolean; onOpen: () => void; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState<'test' | 'remove' | null>(null);
  const [tested, setTested] = useState(false);
  const local = provider?.local ?? false, id = `api-${a.id}`;
  // Asked only while the row is open: both go to the provider.
  const { data: left } = useQuery({ queryKey: [...KEY, a.id, 'balance'], queryFn: () => api.modelApiBalance(a.id), enabled: open && !a.error, staleTime: 60_000, retry: false });
  const { data: all } = useQuery({ queryKey: [...KEY, a.id, 'models'], queryFn: () => api.modelApiModels(a.id), enabled: open && !a.error, staleTime: 300_000, retry: false });
  const run = async (what: 'test' | 'remove', f: () => Promise<unknown>) => { setBusy(what); try { await f(); } catch (e) { toast(said(e), true); } finally { await reload(); setBusy(null); } };
  const site = provider && provider.sites.length > 1 ? provider.sites.find((s) => s.id === a.site) : undefined;
  const priced = a.month.worked > 0;
  return (
    <section className={`capp ${open ? 'open' : ''}`} aria-label={a.name}>
      <div className="capp-h">
        <button type="button" className="capp-main" aria-expanded={open} aria-controls={id} onClick={onOpen}>
          <i className={`conn-dot ${a.error ? 'bad' : 'ok'}`} aria-hidden />
          <span className="capp-t">
            <span className="capp-n"><b>{a.name}</b>{a.error ? <span className="chip bad">{tr('common.needsAttention')}</span> : !a.tools && <span className="chip off">{tr('modelApis.noTools')}</span>}</span>
            <span className="capp-s">{a.model} · {tr('modelApis.thisMonth')} {spent(a.month, local)}</span>
            {!open && a.error && <span className="capp-why bad">{a.error}</span>}
          </span>
        </button>
        <button type="button" className="capp-go" tabIndex={-1} aria-hidden onClick={onOpen}><Arrow /></button>
      </div>
      {open && (
        <div className="capp-b" id={id}>
          {a.error && <p className="capp-full bad">{a.error}</p>}
          {a.detail && <pre className="capp-raw">{a.detail}</pre>}
          {!a.error && !a.tools && <p className="toolwarn">{tr('modelApis.itAnsweredTheTest')}</p>}
          <dl className="capp-d">
            <dt>{tr('common.model')}</dt><dd><Change label={tr('modelApis.model')} shown={<code>{a.model}</code>} value={a.model} list={all?.models} save={async (v) => { await api.setModelApi(a.id, { model: v }); await reload(); }} /></dd>
            {(a.hasKey || !local) && <><dt>Key</dt><dd><Change isKey label="key" shown={<span className="dim">{a.hasKey ? tr('common.inTheKeychain') : tr('modelApis.none')}</span>} save={async (v) => { await api.setModelApi(a.id, { key: v }); await reload(); }} /></dd></>}
            <dt>{tr('common.address')}</dt><dd><code>{a.base}</code><span className="dim">{[site && pick(site.title), formatName(a.format)].filter(Boolean).join(' · ')}</span></dd>
            {left?.balance && <><dt>{tr('modelApis.balance')}</dt><dd>{left.balance.map((b) => money(b.amount, b.currency)).join(' · ')}</dd></>}
            <dt>{tr('common.usage')}</dt><dd><span>{tr('common.today')}{tr('common.text')}{spent(a.today, local)}</span><span>{tr('modelApis.thisMonth2')}{tr('common.text')}{spent(a.month, local)}</span>
              {priced && <span className="dim small">{tr('modelApis.estimatedFromPublicPrices', { pricesAt })}</span>}</dd>
          </dl>
          {tested && !busy && !a.error && <p className="capp-test ok" role="status">{a.tools ? tr('modelApis.itWorksAndCan') : tr('modelApis.itAnswers')}</p>}
          <div className="capp-do">
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void run('test', async () => { setTested(false); await api.testModelApi(a.id); setTested(true); })}>{busy === 'test' ? tr('modelApis.testing') : tr('common.test2')}</button>
            <button type="button" className="btn sm" disabled={busy !== null} onClick={async () => { if (await confirmed(tr('modelApis.removeYesOther', { name: a.name, hasHasKey: !!a.hasKey }), { yes: tr('common.remove'), bad: true })) void run('remove', () => api.removeModelApi(a.id)); }}>{tr('common.remove')}</button>
          </div>
        </div>
      )}
    </section>
  );
}

export function ModelApis() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: api.modelApis, refetchInterval: 60_000 });
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: KEY, exact: true });
  const d = q.data;
  return (
    <section className="plug-group">
      <h3 className="set-group-h apis-h">API<button type="button" className="btn sm" aria-expanded={adding} disabled={!d} onClick={() => setAdding(!adding)}>{adding ? tr('common.cancel') : `＋ ${tr('common.add')}`}</button></h3>
      <p className="capps-intro">{tr('modelApis.modelsYouUseWith')}</p>
      {adding && d && <AddApi providers={d.providers} onAdded={(a) => { setAdding(false); setOpen(a.id); toast(tr('modelApis.added', { name: a.name })); void reload(); }} />}
      {d ? d.list.length > 0 && <div className="capps-list">{d.list.map((a) => <OneApi key={a.id} a={a} provider={d.providers.find((p) => p.id === a.provider)} pricesAt={d.pricesAt} open={open === a.id} onOpen={() => setOpen(open === a.id ? null : a.id)} reload={reload} />)}</div>
        : <p className="empty-note">{q.error ? errorText(q.error) : tr('common.loading')}</p>}
    </section>
  );
}
