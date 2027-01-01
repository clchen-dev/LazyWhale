// "API" on Settings → Models: models used with a key, of a provider LazyWhale knows or at any
// address. One is added only after a test went through. The key is typed in once and never shown again.
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiDraft, ApiFormat, ApiSpend, ModelApi, ModelApis as Apis } from '@ws/shared';
import { ApiError, api, errorText } from '../api';
import { lang, tr } from '../lib/i18n';
import { toast } from '../store';
import { compact } from './AgentUsage';
import { Arrow, inView, said, secret } from './AddedTools';

const KEY = ['model-apis'];
const L = (t: { zh: string; en: string }) => tr(t.zh, t.en);
const FORMATS: [ApiFormat, string][] = [['chat', 'OpenAI Chat Completions'], ['responses', 'OpenAI Responses'], ['messages', 'Anthropic Messages']];
const formatName = (f: ApiFormat) => FORMATS.find(([id]) => id === f)![1];
const money = (n: number, currency = 'USD') => new Intl.NumberFormat(lang() === 'zh' ? 'zh-CN' : 'en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(n);
const dollars = (n: number) => (n > 0 && n < 0.01 ? tr('不到 $0.01', 'under $0.01') : money(n));

interface Bad { text: string; detail: string | null; field: string | null }
const badOf = (e: unknown): Bad => {
  const d = e instanceof ApiError ? e.data : {};
  return { text: said(e), detail: typeof d.detail === 'string' ? d.detail : null, field: typeof d.field === 'string' ? d.field : null };
};
const Trouble = ({ bad }: { bad: Bad }) => <><p className="capp-test bad" role="alert" ref={inView}>{bad.text}</p>{bad.detail && <pre className="capp-raw">{bad.detail}</pre>}</>;

/** "12 calls · 34K tokens · $0.02 (estimate)"; a cost nobody knows is said to be unknown. */
function spent(s: ApiSpend, local: boolean): string {
  if (!s.calls) return tr('还没有使用过', 'not used yet');
  const cost = s.said + s.worked;
  return [tr(`${s.calls} 次调用`, `${s.calls} call${s.calls === 1 ? '' : 's'}`) + (s.failed ? tr(`，${s.failed} 次失败`, `, ${s.failed} failed`) : ''),
    tr(`${compact(s.tokens)} token`, `${compact(s.tokens)} tokens`),
    local ? null : cost > 0 ? dollars(cost) + (s.worked > 0 ? tr('（估算）', ' (estimate)') : '') : null,
    s.unknown ? tr(`${s.unknown} 次费用未知`, `cost not known for ${s.unknown} call${s.unknown === 1 ? '' : 's'}`) : null].filter(Boolean).join(' · ');
}

function Add({ providers, onAdded }: { providers: Apis['providers']; onAdded: (a: ModelApi) => void }) {
  const [d, setD] = useState<ApiDraft>({ provider: '', format: 'chat' });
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
        <label htmlFor="api-p">{tr('服务商', 'Provider')}</label>
        <select id="api-p" className="input" autoFocus value={d.provider} disabled={busy} onChange={(e) => { const x = providers.find((y) => y.id === e.target.value); from({ provider: e.target.value, site: x?.sites[0]?.id, key: '' }); }}>
          <option value="" disabled>{tr('请选择', 'Choose one')}</option>
          {providers.filter((x) => !x.local).map((x) => <option key={x.id} value={x.id}>{L(x.title)}</option>)}
          <optgroup label={tr('这台 Mac 上的服务', 'On this Mac')}>{providers.filter((x) => x.local).map((x) => <option key={x.id} value={x.id}>{L(x.title)}</option>)}</optgroup>
          <optgroup label={tr('其他', 'Other')}><option value="custom">{tr('自行填写地址', 'Another address')}</option></optgroup>
        </select>
        {p && p.sites.length > 1 && <><label htmlFor="api-s">{tr('地区', 'Region')}</label>
          <select id="api-s" className="input" value={d.site} disabled={busy} onChange={(e) => from({ site: e.target.value })}>{p.sites.map((s) => <option key={s.id} value={s.id}>{L(s.title)}</option>)}</select></>}
        {custom && <>
          <label htmlFor="api-n">{tr('名称', 'Name')}</label>
          <input id="api-n" className="input" maxLength={60} value={d.name ?? ''} disabled={busy} placeholder={tr('可不填', 'Optional')} onChange={(e) => setD({ ...d, name: e.target.value })} />
          <label htmlFor="api-u">{tr('地址', 'Address')}</label>
          <input id="api-u" className="input" spellCheck={false} autoComplete="off" value={d.url ?? ''} disabled={busy} {...marked('url')} placeholder="https://example.com/v1" onChange={(e) => from({ url: e.target.value })} />
          <label htmlFor="api-f">{tr('格式', 'Format')}</label>
          <select id="api-f" className="input" value={d.format} disabled={busy} onChange={(e) => from({ format: e.target.value as ApiFormat })}>{FORMATS.map(([id, t]) => <option key={id} value={id}>{t}</option>)}</select>
        </>}
        {(custom || (p && !p.local)) && <>
          <label htmlFor="api-k">API key</label>
          <input id="api-k" className="input" {...secret} value={d.key ?? ''} disabled={busy} {...marked('key')} placeholder={custom ? tr('没有则不填', 'Leave empty if it needs none') : tr('粘贴在这里', 'Paste it here')} onChange={(e) => from({ key: e.target.value })} />
        </>}
        {models !== undefined && <>
          <label htmlFor="api-m">{tr('模型', 'Model')}</label>
          <input id="api-m" className="input" autoFocus list="api-ms" spellCheck={false} autoComplete="off" value={d.model ?? ''} disabled={busy} {...marked('model')}
            placeholder={models?.length ? tr(`从 ${models.length} 个中选择，或直接输入`, `Pick one of ${models.length}, or type a name`) : tr('输入模型名称', 'Type its name')} onChange={(e) => { setD({ ...d, model: e.target.value }); setBad(null); }} />
          <datalist id="api-ms">{(models ?? []).map((m) => <option key={m} value={m} />)}</datalist>
        </>}
      </div>
      {(custom || (p && !p.local)) && <p className="dim small">{tr('密钥会存入这台 Mac 的钥匙串，之后页面不再显示。', "The key is kept in this Mac's Keychain and not shown again.")}{p?.keyPage && <> <a href={p.keyPage} target="_blank" rel="noopener noreferrer">{tr('获取密钥', 'Get a key')}</a></>}</p>}
      {models !== undefined && <p className="dim small">{models === null && tr('该服务不提供模型列表。', 'It does not list its models. ')}{tr('测试会发送一次很短的请求，确认它能否调用工具。', 'The test sends one short request, to see whether the model can call tools.')}</p>}
      {bad && <Trouble bad={bad} />}
      <div className="tooldo">
        <button type="submit" className="btn you" disabled={busy || !ready || (models !== undefined && !d.model?.trim())}>
          {models === undefined ? (busy ? tr('正在连接…', 'Connecting…') : tr('连接', 'Connect')) : busy ? tr('正在测试…', 'Testing…') : tr('测试并添加', 'Test and add')}</button>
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
  if (v === null) return <span className="toolkey">{shown}<button type="button" className="btn sm quiet" aria-label={tr(`更换${label}`, `Change ${label}`)} onClick={() => setV(value ?? '')}>{tr('更换', 'Change')}</button></span>;
  return (
    <>
      <span className="toolkey">
        <input className="input" autoFocus {...(isKey ? secret : { spellCheck: false, autoComplete: 'off', list: 'api-of' })} aria-label={label} value={v} disabled={busy} onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) void go(); if (e.key === 'Escape') close(); }} />
        <button type="button" className="btn sm" disabled={busy || !v.trim()} onClick={() => void go()}>{busy ? tr('正在测试…', 'Testing…') : tr('测试并保存', 'Test and save')}</button>
        <button type="button" className="btn sm quiet" disabled={busy} onClick={close}>{tr('取消', 'Cancel')}</button>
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
            <span className="capp-n"><b>{a.name}</b>{a.error ? <span className="chip bad">{tr('需要处理', 'Needs attention')}</span> : !a.tools && <span className="chip off">{tr('不支持调用工具', 'No tools')}</span>}</span>
            <span className="capp-s">{a.model} · {tr('本月', 'this month')} {spent(a.month, local)}</span>
            {!open && a.error && <span className="capp-why bad">{a.error}</span>}
          </span>
        </button>
        <button type="button" className="capp-go" tabIndex={-1} aria-hidden onClick={onOpen}><Arrow /></button>
      </div>
      {open && (
        <div className="capp-b" id={id}>
          {a.error && <p className="capp-full bad">{a.error}</p>}
          {a.detail && <pre className="capp-raw">{a.detail}</pre>}
          {!a.error && !a.tools && <p className="toolwarn">{tr('测试时它有回应，但没有调用工具。任务需要依靠工具来完成，建议换一个模型。', 'It answered the test but did not call the tool. Tasks work through tools, so another model would do better.')}</p>}
          <dl className="capp-d">
            <dt>{tr('模型', 'Model')}</dt><dd><Change label={tr('模型', 'model')} shown={<code>{a.model}</code>} value={a.model} list={all?.models} save={async (v) => { await api.setModelApi(a.id, { model: v }); await reload(); }} /></dd>
            {(a.hasKey || !local) && <><dt>Key</dt><dd><Change isKey label="key" shown={<span className="dim">{a.hasKey ? tr('已存入钥匙串', 'in the Keychain') : tr('未填写', 'none')}</span>} save={async (v) => { await api.setModelApi(a.id, { key: v }); await reload(); }} /></dd></>}
            <dt>{tr('地址', 'Address')}</dt><dd><code>{a.base}</code><span className="dim">{[site && L(site.title), formatName(a.format)].filter(Boolean).join(' · ')}</span></dd>
            {left?.balance && <><dt>{tr('余额', 'Balance')}</dt><dd>{left.balance.map((b) => money(b.amount, b.currency)).join(' · ')}</dd></>}
            <dt>{tr('用量', 'Usage')}</dt><dd><span>{tr('今天', 'Today')}{tr('：', ': ')}{spent(a.today, local)}</span><span>{tr('本月', 'This month')}{tr('：', ': ')}{spent(a.month, local)}</span>
              {priced && <span className="dim small">{tr(`费用按 ${pricesAt} 的公开价格估算，以服务商的账单为准。`, `Estimated from public prices of ${pricesAt}; the provider's bill is what counts.`)}</span>}</dd>
          </dl>
          {tested && !busy && !a.error && <p className="capp-test ok" role="status">{a.tools ? tr('可以使用，并且支持调用工具。', 'It works and can call tools.') : tr('有回应。', 'It answers.')}</p>}
          <div className="capp-do">
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void run('test', async () => { setTested(false); await api.testModelApi(a.id); setTested(true); })}>{busy === 'test' ? tr('正在测试…', 'Testing…') : tr('测试', 'Test')}</button>
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => { if (confirm(tr(`移除「${a.name}」？${a.hasKey ? '它的密钥也会从钥匙串中删除。' : ''}`, `Remove "${a.name}"?${a.hasKey ? ' Its key is deleted from the Keychain too.' : ''}`))) void run('remove', () => api.removeModelApi(a.id)); }}>{tr('移除', 'Remove')}</button>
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
      <h3 className="set-group-h apis-h">API<button type="button" className="btn sm" aria-expanded={adding} disabled={!d} onClick={() => setAdding(!adding)}>{adding ? tr('取消', 'Cancel') : `＋ ${tr('添加', 'Add')}`}</button></h3>
      <p className="capps-intro">{tr('用自己的密钥接入模型，按用量向服务商付费。目前任务还不能使用它们，后续版本会支持。', 'Models you use with a key of your own and pay the provider for. Tasks cannot run on them yet; that comes next.')}</p>
      {adding && d && <Add providers={d.providers} onAdded={(a) => { setAdding(false); setOpen(a.id); toast(tr(`已添加 ${a.name}`, `Added ${a.name}`)); void reload(); }} />}
      {d ? d.list.length > 0 && <div className="capps-list">{d.list.map((a) => <OneApi key={a.id} a={a} provider={d.providers.find((p) => p.id === a.provider)} pricesAt={d.pricesAt} open={open === a.id} onOpen={() => setOpen(open === a.id ? null : a.id)} reload={reload} />)}</div>
        : <p className="empty-note">{q.error ? errorText(q.error) : tr('加载中…', 'Loading…')}</p>}
    </section>
  );
}
