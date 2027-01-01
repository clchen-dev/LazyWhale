// The Connections page: the apps LazyWhale reads, one row each: is it connected, as whom, when it
// last looked, and what to do when it is not. A press on a row opens what it reads, how often, and its buttons.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppConnection, ConnectionTest } from '@ws/shared';
import { api, errorText } from '../api';
import { AddedTools } from '../components/AddedTools';
import { MailConnect } from '../components/MailConnect';
import { ConnList } from '../components/Side';
import { Switch } from '../components/SettingsRow';
import { toast } from '../store';
import { copyText } from '../lib/clipboard';
import { fmtTime } from '../lib/format';
import { safeHref } from '../lib/safeHref';
import { tr } from '../lib/i18n';
import { useNow, useSnapshot } from '../queries';

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
function ago(at: string, now: number) {
  const m = Math.floor((now - Date.parse(at)) / 60_000);
  return m < 1 ? tr('刚刚同步', 'synced just now') : m < 60 ? tr(`${m} 分钟前同步`, `synced ${m} min ago`) : tr(`${fmtTime(at)} 同步`, `synced ${fmtTime(at)}`);
}
const WORD: Record<AppConnection['state'], () => string> = {
  ok: () => tr('正常', 'Connected'), bad: () => tr('需要处理', 'Needs attention'), retrying: () => tr('重试中', 'Retrying'), starting: () => tr('尚未同步', 'Not synced yet'), paused: () => tr('已暂停', 'Paused'), off: () => tr('已关闭', 'Off'), none: () => tr('未连接', 'Not connected'),
};
function often(l: AppConnection['looks'][number]) {
  const lo = minutes(l.minMs ?? l.everyMs), hi = minutes(l.maxMs ?? l.everyMs);
  return lo === hi ? tr(`每 ${lo} 分钟`, `every ${lo} min`) : tr(`每 ${lo}–${hi} 分钟`, `every ${lo}–${hi} min`);
}

function AppRow({ c, now, open, onOpen, reload }: { c: AppConnection; now: number; open: boolean; onOpen: () => void; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState<'test' | 'sync' | 'flip' | 'drop' | null>(null);
  const [again, setAgain] = useState(false);
  const [tested, setTested] = useState<ConnectionTest | null>(null);
  const run = async (what: 'test' | 'sync' | 'flip' | 'drop', f: () => Promise<unknown>) => {
    setBusy(what);
    try { await f(); await reload(); } catch (e) { toast(errorText(e), true); } finally { setBusy(null); }
  };
  const test = () => run('test', async () => { setTested(null); setTested(await api.testConnection(c.id)); });
  const sync = () => run('sync', () => api.checkWatch(c.id));
  const flip = (on: boolean) => run('flip', () => api.setSettings({ channels: { [c.id]: on } }));
  const drop = () => {
    if (!confirm(tr(`断开 ${c.name}？\n\nLazyWhale 会删除保存的地址和${c.connect!.code}，不再读取新邮件。已经收到的消息会保留。`, `Disconnect ${c.name}?\n\nLazyWhale forgets the address and the ${c.connect!.code.toLowerCase()} and reads no new mail. Messages you already have stay.`))) return;
    void run('drop', () => api.disconnectMail(c.id));
  };
  const none = c.state === 'none';
  const live = c.state !== 'paused' && c.state !== 'off' && !none;
  const never = c.state === 'paused' && !c.lastOkAt;
  const line = [c.account, c.via.text, live && c.lastOkAt ? ago(c.lastOkAt, now) : null].filter(Boolean).join(' · ');
  const id = `conn-${c.id}`;
  return (
    <section className={`capp ${open ? 'open' : ''}`} aria-label={c.name}>
      <div className="capp-h">
        <button type="button" className="capp-main" aria-expanded={open} aria-controls={id} onClick={onOpen}>
          <i className={`conn-dot ${c.state === 'ok' ? 'ok' : c.state === 'bad' ? 'bad' : ''}`} aria-hidden />
          <span className="capp-t">
            <span className="capp-n"><b>{c.name}</b>{c.state !== 'ok' && <span className={`chip ${c.state === 'bad' ? 'bad' : 'off'}`}>{never ? tr('未开启', 'Not on') : WORD[c.state]()}</span>}</span>
            <span className="capp-s">{line}</span>
            {c.text && !open && <span className={`capp-why ${c.state === 'bad' ? 'bad' : ''}`}>{c.text}</span>}
          </span>
        </button>
        {c.state === 'bad' && c.fixUrl && <a className="btn sm" href={safeHref(c.fixUrl)} target="_blank" rel="noopener noreferrer">{tr('重新连接', 'Reconnect')} ↗</a>}
        {none && !open && <button type="button" className="btn sm" onClick={onOpen}>{tr('连接', 'Connect')}</button>}
        {c.state === 'paused' && <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void flip(true)}>{never ? tr('前往', 'Turn on') : tr('恢复', 'Resume')}</button>}
        <button type="button" className="capp-go" tabIndex={-1} aria-hidden onClick={onOpen}><svg className="capp-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg></button>
      </div>
      {open && (
        <div className="capp-b" id={id}>
          {c.text && <p className={`capp-full ${c.state === 'bad' ? 'bad' : ''}`}>{c.text}</p>}
          {c.detail && <pre className="capp-raw">{c.detail}</pre>}
          {c.fixCommand && (
            <p className="capp-cmd"><span>{tr('请在终端运行：', 'Run in a terminal:')}</span> <code>{c.fixCommand}</code>
              <button type="button" className="btn sm quiet" onClick={async () => toast((await copyText(c.fixCommand!)) ? tr('已复制', 'Copied') : tr('复制失败', 'Copy failed'))}>{tr('复制', 'Copy')}</button></p>
          )}
          {c.connect && (none || again) && <MailConnect c={c} onDone={async () => { setAgain(false); setTested(null); await reload(); }} onCancel={none ? undefined : () => setAgain(false)} />}
          {!none && !again && <dl className="capp-d">
            <dt>{tr('连接方式', 'Connected with')}</dt><dd>{c.via.text}</dd>
            <dt>{tr('读取哪些内容', 'What it reads')}</dt><dd>{c.reads.map((r) => <span key={r}>{r}</span>)}</dd>
            {live && c.looks.length > 0 && <><dt>{tr('检查频率', 'How often')}</dt><dd>{c.looks.map((l) => <span key={l.source}>{c.looks.length > 1 ? `${l.source === 'channels' ? tr('频道', 'Channels') : tr('消息', 'Messages')}${tr('：', ': ')}` : ''}{often(l)}</span>)}</dd></>}
          </dl>}
          {tested && <p className={`capp-test ${tested.ok ? 'ok' : 'bad'}`} role="status">{tested.text}</p>}
          {c.state !== 'off' && !none && !again && (
            <div className="capp-do">
              <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void test()}>{busy === 'test' ? tr('测试中…', 'Testing…') : tr('测试连接', 'Test')}</button>
              {live && <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void sync()}>{busy === 'sync' ? tr('正在同步…', 'Syncing…') : tr('立即同步', 'Sync now')}</button>}
              {c.connect && <><button type="button" className="btn sm" disabled={busy !== null} onClick={() => setAgain(true)}>{tr('更换', 'Change')}</button>
                <button type="button" className="btn sm" disabled={busy !== null} onClick={drop}>{busy === 'drop' ? tr('正在断开…', 'Disconnecting…') : tr('断开', 'Disconnect')}</button></>}
              <span className="grow" />
              <span className="capp-sw"><span>{tr('接收新消息', 'Get new messages')}</span><Switch on={c.state !== 'paused'} disabled={busy !== null} label={tr(`接收 ${c.name} 的新消息`, `Get new messages from ${c.name}`)} onFlip={(on) => void flip(on)} /></span>
            </div>
          )}
          {c.state === 'paused' && <p className="dim small capp-note">{never ? tr('从开启时起读取，之前的消息不会提醒。', 'Turned on, it starts reading. Messages that were already there will not notify you.') : tr('暂停期间不读取新消息，已收到的会保留。恢复后从暂停处继续读取。', 'While paused nothing new is read; what you already have stays. Resumed, it reads on from where it stopped.')}</p>}
        </div>
      )}
    </section>
  );
}

export function ConnectionsPage() {
  const { data: snap } = useSnapshot();
  const qc = useQueryClient();
  const now = useNow(30_000);
  const q = useQuery({ queryKey: ['connections'], queryFn: api.connections, refetchInterval: 60_000 });
  const [open, setOpen] = useState<string | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ['connections'] });
  // A look ended or a switch was flipped: the page follows without waiting for its own next read.
  const news = JSON.stringify([(snap?.watch ?? []).map((w) => [w.source, w.state, w.lastOkAt, w.error, w.connector?.state]), snap?.settings?.channels]);
  useEffect(() => { void reload(); }, [news]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <main className="main task wide" aria-label={tr('连接', 'Connections')}>
      <header className="page-bar"><h1>{tr('连接', 'Connections')}</h1></header>
      <div className="pane"><div className="capps">
        <h2 className="capps-h">{tr('消息与工作', 'Messages and work')}</h2>
        <p className="capps-intro">{tr('LazyWhale 从这些应用读取新消息。这里只读取；需要对外发送的内容仍会先征求你的同意。', 'LazyWhale reads new messages from these apps. It only reads here; anything to be sent still asks you first.')}</p>
        {q.data ? <div className="capps-list">{q.data.map((c) => <AppRow key={c.id} c={c} now={now} open={open === c.id} onOpen={() => setOpen(open === c.id ? null : c.id)} reload={reload} />)}</div>
          : <p className="empty-note">{q.error ? tr(`无法读取连接状态：${errorText(q.error)}`, `Cannot read the connections: ${errorText(q.error)}`) : tr('加载中…', 'Loading…')}</p>}
        <AddedTools />
        {!!snap?.status?.access.length && <>
          <h2 className="capps-h">{tr('登录与网络', 'Sign-ins and network')}</h2>
          <p className="capps-intro">{tr('LazyWhale 和任务都需要用到。LazyWhale 会定时检查；出现问题时，左下角的圆点会变红。', 'What LazyWhale and its tasks rely on. LazyWhale checks them by itself; when one is in trouble, the dot at the bottom left turns red.')}</p>
          <div className="capps-checks"><ConnList list={snap.status.access} /></div>
        </>}
      </div></div>
    </main>
  );
}
