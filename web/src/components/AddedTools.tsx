// "Tools for tasks" on the Connections page: tools the user adds by pasting a link, a command or
// JSON. Pasting only reads it; nothing starts before the button that says so. A key is typed in once and never shown.
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LIVE_STATES, type AddedServer, type ToolDraft, type ToolKey, type ToolSignIn } from '@ws/shared';
import { ApiError, api, errorText } from '../api';
import { tr } from '../lib/i18n';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { Switch } from './SettingsRow';

export const said = (e: unknown) => (e instanceof ApiError ? e.message : errorText(e));
export const Arrow = () => <svg className="capp-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg>;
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
      <span>{went ? tr('请在新打开的页面中登录，完成后这里会自动继续。', 'Sign in on the page that opened; this goes on by itself.') : tr(`需要登录，将打开 ${new URL(to.url).host}。`, `It wants you to sign in, at ${new URL(to.url).host}.`)}</span>
      <a className={went ? 'btn' : 'btn you'} href={to.url} target="_blank" rel="noopener noreferrer" onClick={() => setWent(true)}>{went ? tr('重新打开', 'Open it again') : tr('前往登录', 'Sign in')}</a>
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
        <label htmlFor={`tn-${from.name}`}>{tr('名称', 'Name')}</label>
        <input id={`tn-${from.name}`} className="input" value={d.name} maxLength={60} onChange={(e) => setD({ ...d, name: e.target.value })} />
        <span>{d.kind === 'http' ? tr('地址', 'Address') : tr('命令', 'Command')}</span><code>{line}</code>
        {d.keys.map((k, i) => [
          <label key={`l${k.where}${k.name}`} htmlFor={`tk-${from.name}-${i}`}>{k.name}</label>,
          <input key={`i${k.where}${k.name}`} id={`tk-${from.name}-${i}`} className="input" {...secret} value={k.value ?? ''} placeholder={tr('粘贴在这里', 'Paste it here')} onChange={(e) => setD({ ...d, keys: d.keys.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />,
        ])}
      </div>
      {d.keys.length > 0 && <p className="dim small">{tr('这些内容保存在这台 Mac 的钥匙串中，之后页面不再显示。', 'These are kept in this Mac\'s Keychain and not shown again.')}</p>}
      {d.kind === 'stdio' && <p className="toolwarn">{tr('这条命令会在你的 Mac 上运行第三方程序，它可以读写你的文件。请确认来源可信后再运行。', 'This command runs someone else\'s program on your Mac, and it can read and change your files. Run it only if you trust where it comes from.')}</p>}
      {bad && <><p className="capp-test bad" role="alert" ref={inView}>{bad.text}</p>{bad.detail && <pre className="capp-raw">{bad.detail}</pre>}</>}
      {sign && <SignIn to={sign} onDone={onAdded} onFail={(text, detail) => { setSign(null); setBad({ text, detail }); }} />}
      {!sign && <div className="tooldo">
        <button type="submit" className="btn you" disabled={busy || !d.name.trim() || d.keys.some((k) => !k.value)}>
          {busy ? tr('正在连接，首次连接可能需要一分钟…', 'Connecting, the first time may take a minute…') : d.kind === 'stdio' ? tr('运行并测试', 'Run and test') : tr('连接并测试', 'Connect and test')}</button>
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
      <p><label htmlFor="tool-paste">{tr('粘贴一个链接、一条命令，或从别处复制的 JSON 配置：', 'Paste a link, a command, or a JSON configuration copied from elsewhere:')}</label></p>
      <textarea id="tool-paste" autoFocus spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder={'https://example.com/mcp\nnpx -y some-mcp\n{ "mcpServers": { … } }'} />
      {bad && <p className="capp-test bad" role="status">{bad}</p>}
      {drafts.list.map((d, i) => <Draft key={`${drafts.n}-${i}`} from={d} onAdded={(s) => { if (drafts.list.length > 1) setDrafts({ n: drafts.n, list: drafts.list.filter((_, j) => j !== i) }); onAdded(s); if (drafts.list.length < 2) onClose(); }} />)}
    </div>
  );
}

function KeyLine({ s, k, onDone }: { s: AddedServer; k: ToolKey; onDone: () => Promise<unknown> }) {
  const [v, setV] = useState<string | null>(null);
  const save = async () => { try { await api.setTool(s.id, { key: { ...k, value: v! } }); setV(null); toast(tr('已更换', 'Replaced')); await onDone(); } catch (e) { toast(said(e), true); } };
  return (
    <span className="toolkey"><code>{k.name}</code>
      {v === null ? <><span className="dim">{tr('已存入钥匙串', 'in the Keychain')}</span><button type="button" className="btn sm quiet" onClick={() => setV('')}>{tr('更换', 'Replace')}</button></>
        : <><input className="input" {...secret} autoFocus aria-label={k.name} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && v) void save(); if (e.key === 'Escape') setV(null); }} />
          <button type="button" className="btn sm" disabled={!v} onClick={() => void save()}>{tr('保存', 'Save')}</button><button type="button" className="btn sm quiet" onClick={() => setV(null)}>{tr('取消', 'Cancel')}</button></>}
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
  const line = [tr(`${s.tools.length} 个工具`, `${s.tools.length} tool${s.tools.length === 1 ? '' : 's'}`), free ? tr(`${free} 个免批准`, `${free} run${free === 1 ? 's' : ''} without asking`) : tr('每次都需要你批准', 'always asks you'), s.scope === 'all' ? null : tr(`供 ${s.scope.length} 个任务使用`, `for ${s.scope.length} task${s.scope.length === 1 ? '' : 's'}`)].filter(Boolean).join(' · ');
  const id = `tool-${s.id}`;
  return (
    <section className={`capp ${open ? 'open' : ''}`} aria-label={s.name}>
      <div className="capp-h">
        <button type="button" className="capp-main" aria-expanded={open} aria-controls={id} onClick={onOpen}>
          <i className={`conn-dot ${!s.on ? '' : s.error ? 'bad' : 'ok'}`} aria-hidden />
          <span className="capp-t">
            <span className="capp-n"><b>{s.name}</b>{!s.on ? <span className="chip off">{tr('已关闭', 'Off')}</span> : s.error ? <span className="chip bad">{tr('需要处理', 'Needs attention')}</span> : null}</span>
            <span className="capp-s">{line}</span>
            {!open && s.error && <span className="capp-why bad">{s.error}</span>}
            {!open && !s.error && changed.length > 0 && <span className="capp-why">{tr(`${changed.map((t) => t.name).join('、')} 有变化，使用前会重新请你批准`, `${changed.map((t) => t.name).join(', ')} changed and asks again`)}</span>}
          </span>
        </button>
        <button type="button" className="capp-go" tabIndex={-1} aria-hidden onClick={onOpen}><Arrow /></button>
      </div>
      {open && (
        <div className="capp-b" id={id}>
          {s.error && <p className="capp-full bad">{s.error}</p>}
          {s.detail && <pre className="capp-raw">{s.detail}</pre>}
          {sign ? <SignIn to={sign} onDone={() => { setSign(null); toast(tr('登录成功', 'Signed in')); void reload(); }} onFail={(text) => { setSign(null); toast(text, true); void reload(); }} />
            : s.signedOut && <p className="capp-full"><button type="button" className="btn you" disabled={busy !== null} onClick={() => void run('test', async () => { const r = await api.signInTool(s.id); if ('signIn' in r) setSign(r.signIn); })}>{tr('重新登录', 'Sign in again')}</button></p>}
          <dl className="capp-d">
            <dt>{s.kind === 'http' ? tr('地址', 'Address') : tr('命令', 'Command')}</dt><dd><code>{s.where}</code></dd>
            {s.keys.length > 0 && <><dt>{tr('Key', 'Keys')}</dt><dd>{s.keys.map((k) => <KeyLine key={`${k.where}${k.name}`} s={s} k={k} onDone={reload} />)}</dd></>}
            {s.login && <><dt>{tr('登录', 'Sign-in')}</dt><dd>{s.signedOut ? tr('已过期', 'ran out') : tr('通过浏览器登录，已加密保存在这台 Mac 上', 'signed in in the browser; kept encrypted on this Mac')}</dd></>}
            <dt>{tr('供谁使用', 'Who gets it')}</dt>
            <dd>
              <select className="input" aria-label={tr('供谁使用', 'Who gets it')} value={s.scope === 'all' ? 'all' : 'some'} disabled={busy !== null} onChange={(e) => void set({ scope: e.target.value === 'all' ? 'all' : [] })}>
                <option value="all">{tr('所有任务', 'All tasks')}</option><option value="some">{tr('仅限选中的任务', 'Only chosen tasks')}</option>
              </select>
              {s.scope !== 'all' && <div className="toolpick">{tasks.length ? tasks.map((t) => {
                const has = s.scope.includes(t.id);
                return <label key={t.id}><input type="checkbox" checked={has} disabled={busy !== null} onChange={() => void set({ scope: has ? (s.scope as string[]).filter((x) => x !== t.id) : [...(s.scope as string[]), t.id] })} />{t.title}</label>;
              }) : <span className="dim">{tr('当前没有进行中的任务。', 'No task is open now.')}</span>}</div>}
            </dd>
          </dl>
          <div className="toollist">
            <div className="toollist-h"><span>{tr('工具', 'Tool')}</span><span>{tr('免批准，直接使用', 'Run without asking me')}</span></div>
            {s.tools.map((t) => (
              <div className="toolrow" key={t.name}>
                <span><b>{t.name}{t.saysReadOnly && <span className="chip off" title={tr('这是工具自己的声明，懒鲸未经核实', 'It says so itself; LazyWhale did not check')}>{tr('自称只读', 'says read-only')}</span>}</b>
                  {t.description && <small title={t.description}>{t.description}</small>}
                  {t.changed && <small className="capp-why bad">{tr('它的说明或参数有变化，之前的免批准已失效。请查看后重新开启。', 'Its description or parameters changed, so it asks again. Look at it before you turn this back on.')}</small>}</span>
                <Switch on={t.released} disabled={busy !== null} label={tr(`${t.name} 免批准`, `Run ${t.name} without asking`)} onFlip={(on) => void set({ release: { tool: t.name, on } })} />
              </div>
            ))}
          </div>
          {tested && !busy && !s.error && <p className="capp-test ok" role="status">{tr(`连接成功，共 ${s.tools.length} 个工具。`, `Connected; it offers ${s.tools.length} tool${s.tools.length === 1 ? '' : 's'}.`)}</p>}
          <div className="capp-do">
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void run('test', async () => { setTested(false); await api.testTool(s.id); setTested(true); })}>{busy === 'test' ? tr('测试中…', 'Testing…') : tr('测试连接', 'Test')}</button>
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => { if (confirm(tr(`删除「${s.name}」？它的密钥和登录信息也会从这台 Mac 上删除。`, `Remove "${s.name}"? Its keys and sign-in are deleted from this Mac too.`))) void run('set', () => api.removeTool(s.id)); }}>{tr('删除', 'Remove')}</button>
            <span className="grow" />
            <span className="capp-sw"><span>{tr('供任务使用', 'Offer to tasks')}</span><Switch on={s.on} disabled={busy !== null} label={tr(`允许任务使用 ${s.name}`, `Offer ${s.name} to tasks`)} onFlip={(on) => void set({ on })} /></span>
          </div>
        </div>
      )}
    </section>
  );
}

export function AddedTools() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['tools'], queryFn: api.addedTools, refetchInterval: 60_000 });
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ['tools'] });
  return (
    <>
      <h2 className="capps-h next">{tr('供任务使用的工具', 'Tools for tasks')}<button type="button" className="btn sm" aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? tr('取消', 'Cancel') : `＋ ${tr('添加', 'Add')}`}</button></h2>
      <p className="capps-intro">{tr('任务可以使用你在这里添加的工具（MCP）。除非开启「免批准」，每次调用都会先征求你的同意。只有新建的任务才能看到新添加的工具。', 'Tasks can use the tools (MCP) you add here. Every call asks you first, unless you let a tool run without asking. A new tool shows up in tasks started after it.')}</p>
      {adding && <Add onClose={() => setAdding(false)} onAdded={(id) => { setOpen(id); void reload().then(() => { const s = qc.getQueryData<AddedServer[]>(['tools'])?.find((x) => x.id === id); if (s) toast(tr(`已添加 ${s.name}，共 ${s.tools.length} 个工具`, `Added ${s.name} with ${s.tools.length} tool${s.tools.length === 1 ? '' : 's'}`)); }); }} />}
      {q.data ? q.data.length > 0 && <div className="capps-list">{q.data.map((s) => <ToolServer key={s.id} s={s} open={open === s.id} onOpen={() => setOpen(open === s.id ? null : s.id)} reload={reload} />)}</div>
        : <p className="empty-note">{q.error ? errorText(q.error) : tr('加载中…', 'Loading…')}</p>}
    </>
  );
}
