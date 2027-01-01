// Exporting conversations, on the conversations page (routes/History.tsx): which ones, what goes in, how far it is, and
// where the zip is. The plugin does the work (plugins/history); closing the page does not stop it.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PastTalk, TalkExportState } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { Row, Switch } from './SettingsRow';

const KEY = ['plugin', 'lazywhale.history'];
export const useTalkExport = (on: boolean) => useQuery({ queryKey: KEY, queryFn: api.talkExport, enabled: on }).data;
export type Scope = 'all' | 'span' | 'pick';
const many = (n: number) => tr(`${n} 个对话`, `${n} conversation${n === 1 ? '' : 's'}`);
const places = (n: number) => tr(`${n} 处`, `${n} place${n === 1 ? '' : 's'}`);
const day = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function TalkExport({ talks, scope, setScope, picked, size, state, close }: {
  talks: PastTalk[]; scope: Scope; setScope: (s: Scope) => void; picked: ReadonlySet<string>; size: (bytes: number) => string; state: TalkExportState | undefined; close: () => void;
}) {
  const qc = useQueryClient();
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 29 * 864e5).toISOString())), [to, setTo] = useState(() => day(new Date().toISOString()));
  const [mask, setMask] = useState(true), [original, setOriginal] = useState(false), [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<TalkExportState | unknown>) => { setBusy(true); try { await f(); await qc.invalidateQueries({ queryKey: KEY }); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  // One that went on for some days counts when any of them is in the range.
  const list = talks.filter((t) => (scope === 'all' ? true : scope === 'pick' ? picked.has(t.id) : (!from || day(t.lastAt) >= from) && (!to || day(t.firstAt) <= to)));
  const ids = list.map((t) => t.id), key = ids.join(' ');
  const job = state?.job, last = state?.last, idle = !!state && !job && !last;
  // What looks like a password is counted once the choice stands still, and not while the zip is made.
  useEffect(() => {
    if (!idle) return;
    const wait = setTimeout(() => void api.checkTalks(ids, key).catch(() => undefined), 500);
    return () => clearTimeout(wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, idle]);
  useEffect(() => () => void api.checkTalks([], '').catch(() => undefined), []);

  if (!state) return <div className="set-card past-x"><p className="dim small">{tr('读取中…', 'Loading…')}</p></div>;
  if (job) return (
    <section className="set-card past-x" aria-label={tr('导出对话', 'Export conversations')}>
      <div className="past-xf">
        <div className="past-xt" role="status">
          <b>{job.stage === 'zip' ? tr('正在打包…', 'Making the zip…') : tr(`正在导出第 ${Math.min(job.done + 1, job.total)} 个，共 ${job.total} 个`, `Exporting ${Math.min(job.done + 1, job.total)} of ${job.total}`)}</b>
          <small>{job.title || tr('可以离开这个页面，导出会继续进行。', 'You can leave this page; it goes on.')}</small>
        </div>
        <button type="button" className="btn sm" disabled={busy} onClick={() => void act(api.cancelTalkExport)}>{tr('停止', 'Stop')}</button>
      </div>
      <div className="meter-bar" role="progressbar" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done} aria-label={tr('导出进度', 'Export progress')}><i style={{ width: `${(job.done / Math.max(1, job.total)) * 100}%` }} /></div>
    </section>
  );
  if (last) return (
    <section className="set-card past-x" aria-label={tr('导出对话', 'Export conversations')}>
      <div className="past-xf">
        <div className="past-xt" role="status">
          <b>{last.gone ? tr('这个文件已不存在', 'This file is gone') : last.own ? tr('已导出，但未能放入「下载」文件夹', 'Exported, but not to Downloads') : tr('已导出到「下载」文件夹', 'Exported to Downloads')}</b>
          <small>{last.name} · {size(last.bytes)} · {many(last.conversations)}{last.hidden > 0 && ` · ${tr(`已遮盖 ${places(last.hidden)}`, `${places(last.hidden)} hidden`)}`}</small>
          {last.own && !last.gone && <small>{tr('macOS 不允许 LazyWhale 写入「下载」文件夹。用右侧的按钮可以找到它。', 'macOS does not let LazyWhale write there. The button shows you where it is.')}</small>}
          {last.missing > 0 && <small>{tr(`有 ${last.missing} 个图片或文件早已不存在，未包含在内。`, `${last.missing} image${last.missing === 1 ? ' or file was' : 's or files were'} already gone and left out.`)}</small>}
          {last.failed.length > 0 && <small className="bad">{tr(`${last.failed.length} 个读取失败：`, `${last.failed.length} could not be read: `)}{last.failed.slice(0, 5).join(tr('、', ', '))}{last.failed.length > 5 && '…'}</small>}
        </div>
        {!last.gone && <button type="button" className="btn sm" disabled={busy} onClick={() => void act(api.revealTalkExport)}>{tr('在访达中显示', 'Show in Finder')}</button>}
        <button type="button" className="btn sm quiet" disabled={busy} onClick={() => { close(); void act(api.clearTalkExport); }}>{tr('完成', 'Done')}</button>
      </div>
      <p className="dim small past-xn">{tr('想让其他 AI 接着做：解压后在该文件夹中打开 Codex 或 Claude Code，告诉它「接着做《标题》」。', 'To go on with another AI: unzip it, open Codex or Claude Code in that folder and say "go on with <title>".')}</p>
    </section>
  );

  const c = state.check?.key === key ? state.check : null, checked = !!c && c.done === c.total;
  const bytes = list.reduce((n, t) => n + (t.bytes ?? 0), 0);
  const scopes: [Scope, string][] = [['all', tr('全部', 'All')], ['span', tr('一段时间', 'A period')], ['pick', tr('手动选择', 'Pick some')]];
  const seen = !list.length ? '' : !checked ? tr(`正在检查 ${c?.done ?? 0} / ${list.length}…`, `Checking ${c?.done ?? 0} of ${list.length}…`)
    : c.found ? (mask ? tr(`找到 ${places(c.found)}，导出时会遮盖。`, `Found ${places(c.found)}; they will be hidden.`) : tr(`找到 ${places(c.found)}，会原样导出。`, `Found ${places(c.found)}; they will be written as they are.`)) : tr('没有发现。', 'None found.');
  return (
    <section className="set-card past-x" aria-label={tr('导出对话', 'Export conversations')}>
      <Row label={tr('导出范围', 'Which ones')} hint={scope === 'pick' ? tr('请在下方列表中勾选。', 'Tick them in the list below.') : undefined}>
        <div className="past-xs">
          <div className="segc" role="radiogroup" aria-label={tr('导出范围', 'Which ones')}>
            {scopes.map(([k, name]) => <button key={k} type="button" role="radio" aria-checked={scope === k} onClick={() => setScope(k)}>{name}</button>)}
          </div>
          {scope === 'span' && <div className="past-xd">
            <input type="date" className="input" value={from} max={to || undefined} aria-label={tr('开始日期', 'From')} onChange={(e) => setFrom(e.target.value)} />
            <span className="dim">{tr('至', 'to')}</span>
            <input type="date" className="input" value={to} min={from || undefined} aria-label={tr('结束日期', 'To')} onChange={(e) => setTo(e.target.value)} />
          </div>}
        </div>
      </Row>
      <Row label={tr('遮盖密码和 token', 'Hide passwords and tokens')} hint={<><span className={!mask && checked && c.found ? 'bad' : undefined} role="status">{seen}</span> {tr('检查不保证找出全部，也不包括图片和文件里的内容。', 'The check may miss some, and does not look inside images and files.')}</>}>
        <Switch on={mask} label={tr('遮盖密码和 token', 'Hide passwords and tokens')} onFlip={setMask} />
      </Row>
      <Row label={tr('附带原始记录', 'Add the original records')} hint={tr('各个 AI 自己的记录文件。通常用不到，会让压缩包大很多。', "Each AI's own record files. Rarely needed, and the zip gets much larger.")}>
        <Switch on={original} label={tr('附带原始记录', 'Add the original records')} onFlip={setOriginal} />
      </Row>
      {state.failure && <p className="bad small past-xn" role="alert">{state.failure}</p>}
      <div className="past-xf past-xe">
        <span className="dim small">{list.length ? `${many(list.length)}${bytes ? tr(`，记录共 ${size(bytes)}`, `, ${size(bytes)} of records`) : ''}` : scope === 'pick' ? tr('尚未选择', 'None picked yet') : tr('这段时间没有对话', 'No conversations in this period')}</span>
        <button type="button" className="btn sm quiet" onClick={close}>{tr('取消', 'Cancel')}</button>
        {/* Without hiding, the count is what tells you what you are about to write out. */}
        <button type="button" className="btn sm you" disabled={busy || !list.length || (!mask && !checked)} onClick={() => void act(() => api.startTalkExport({ ids, mask, original }))}>{tr('导出', 'Export')}</button>
      </div>
    </section>
  );
}
