// Settings → Plugins: every plugin with its switch, and a page of its own for each (/settings/<its short name>). The
// switch works at once (app/server/src/core/extensions.ts setPluginOn). A plugin's own settings are drawn from its manifest
// (contributes.settings), so a plugin needs no code here; `body` is for the few that show more (voice, pets, messages).
import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { PluginInfo, PluginSetting } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { home } from '../lib/format';
import { tr } from '../lib/i18n';
import { SettingsIcon } from '../components/SettingsIcon';
import { Row, Switch, Value } from '../components/SettingsRow';
import { AgentUsage } from '../components/AgentUsage';

/** Plugins whose page has more than their manifest's settings (Settings.tsx BODY). */
const WITH_BODY = ['messages', 'pets', 'voice', 'cron', 'history'];

/** The plugins the page shows: not those on their way out. */
export const usePlugins = () => useQuery({ queryKey: ['plugins'], queryFn: api.plugins, staleTime: 30_000 }).data?.filter((p) => !p.retiring);
/** Its part of the address. */
export const sectionOf = (p: PluginInfo) => (p.id === 'watchers' ? 'messages' : p.id.replace(/^lazywhale\./, ''));
/** Lets tasks run on another agent: it stands on the Models page (Models.tsx), not among the plugins. */
export const isAgent = (p: PluginInfo) => !!p.agents?.length;
/** Has its place on another page: an agent under Models, an app under Connections. An app's plugin that is off stays listed, or nothing could turn it on again. */
export const elsewhere = (p: PluginInfo) => isAgent(p) || (!!p.connectors?.length && p.on);
export const nameOf = (p: PluginInfo) => tr(p.name.zh, p.name.en);

/** Runs one change to a plugin, says what went wrong. */
function useAct() {
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>, done?: string) => { setBusy(true); try { await f(); if (done) toast(done); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  return { busy, act };
}

/** Has a switch: not a part of LazyWhale, nor one of the older plugins, which start with the server. */
export const canFlip = (p: PluginInfo) => !p.core && !!p.hosted;

export function PluginSwitch({ p }: { p: PluginInfo }) {
  const { busy, act } = useAct();
  if (!canFlip(p)) return null;
  return <Switch on={p.on} disabled={busy} label={nameOf(p)} onFlip={(on) => void act(() => api.setPluginOn(p.id, on), on ? tr(`已开启 ${nameOf(p)}`, `${nameOf(p)} is on`) : tr(`已关闭 ${nameOf(p)}`, `${nameOf(p)} is off`))} />;
}

/** On, off or in trouble, in words beside the page's name. */
function Status({ p }: { p: PluginInfo }) {
  if (trouble(p)) return <span className="set-status bad">{tr('启动失败', 'Did not start')}</span>;
  if (p.core) return <span className="set-status on" title={tr('LazyWhale 自身的组成部分，不能关闭', 'Part of LazyWhale: it cannot be turned off')}>{tr('内置，始终开启', 'Built in, always on')}</span>;
  return p.on ? <span className="set-status on">{tr('已启用', 'On')}</span> : <span className="set-status">{tr('已关闭', 'Off')}</span>;
}

/** Why one that is on does not run. */
export const trouble = (p: PluginInfo) => (p.on || p.core) && p.state !== 'running' && p.error ? p.error : null;

/** `tools`: the parts of LazyWhale that stand among the plugins; `place`: the order of both (Settings.tsx). */
export function Plugins({ tools, place }: { place: (id: string) => number; tools: { id: string; name: string; intro: string; Flip?: () => ReactNode }[] }) {
  const list = usePlugins()?.filter((p) => !elsewhere(p));
  if (!list) return <p className="dim small">{tr('读取中…', 'Loading…')}</p>;
  type Line = { id: string; name: string; hint: ReactNode; open: string; flip: ReactNode; flips: boolean };
  const lines: Line[] = [
    ...tools.map((t): Line => ({ id: t.id, name: t.name, hint: t.intro, open: tr('设置', 'Settings'), flip: t.Flip && <t.Flip />, flips: !!t.Flip })),
    ...list.map((p): Line => ({
      id: sectionOf(p), name: nameOf(p), flips: !p.core, flip: <PluginSwitch p={p} />,
      open: p.settings?.length || WITH_BODY.includes(sectionOf(p)) ? tr('设置', 'Settings') : tr('详情', 'Details'),
      hint: <>
        {tr(p.description.zh, p.description.en)}
        {trouble(p) && <><br /><span className="bad">{tr('启动失败：', 'It did not start: ')}{trouble(p)}</span></>}
      </>,
    })),
  ].sort((a, b) => place(a.id) - place(b.id));
  const group = (title: string, of: Line[]) => of.length > 0 && (
    <section className="plug-group">
      <h3 className="set-group-h">{title}</h3>
      <div className="set-card">{of.map((l) => (
        <Row key={l.id} label={<Link to="/settings/$section" params={{ section: l.id }} className="plug-name"><SettingsIcon id={l.id} />{l.name}</Link>} hint={l.hint}>
          <Link to="/settings/$section" params={{ section: l.id }} className="btn sm quiet">{l.open}</Link>
          {l.flip}
        </Row>
      ))}</div>
    </section>
  );
  return (
    <>
      {group(tr('始终开启', 'Always on'), lines.filter((l) => !l.flips))}
      {group(tr('可开关', 'On or off as you like'), lines.filter((l) => l.flips))}
    </>
  );
}

/** Text and numbers are saved when you leave the box or press Enter. */
function Typed({ d, disabled, save }: { d: Extract<PluginSetting, { type: 'text' | 'number' }>; disabled: boolean; save: (v: string | number) => void }) {
  const [v, setV] = useState<string | null>(null);
  const commit = () => {
    if (v === null) return;
    setV(null);
    if (v === String(d.value)) return;
    if (d.type === 'text') save(v); else if (v.trim()) save(Number(v));
  };
  return (
    <input className="set-in" type={d.type} value={v ?? String(d.value)} disabled={disabled} aria-label={tr(d.title.zh, d.title.en)}
      {...(d.type === 'number' ? { min: d.min, max: d.max } : { placeholder: d.placeholder && tr(d.placeholder.zh, d.placeholder.en) })}
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit(); }} />
  );
}

/** A plugin's own settings, as its manifest lists them. */
function SettingsForm({ p }: { p: PluginInfo }) {
  const { busy, act } = useAct();
  return (p.settings ?? []).map((d) => {
    const save = (v: string | number | boolean) => void act(() => api.setPluginSettings(p.id, { [d.key]: v }));
    const title = tr(d.title.zh, d.title.en);
    return (
      <Row key={d.key} label={title} hint={d.description && tr(d.description.zh, d.description.en)}>
        {d.type === 'boolean' ? <Switch on={d.value} disabled={busy} label={title} onFlip={save} />
          : d.type === 'choice' ? <select value={d.value} disabled={busy} aria-label={title} onChange={(e) => save(e.target.value)}>{d.options.map((o) => <option key={o.value} value={o.value}>{tr(o.label.zh, o.label.en)}</option>)}</select>
          : <Typed d={d} disabled={busy} save={save} />}
      </Row>
    );
  });
}

function Details({ p }: { p: PluginInfo }) {
  const { busy, act } = useAct();
  const h = p.hosted;
  const list = (l: string[] | undefined) => (l?.length ? l.join(tr('、', ', ')) : null);
  const rows = ([
    [tr('编号', 'Id'), p.id], [tr('版本', 'Version'), h?.version], [tr('来源', 'From'), h && (h.builtIn ? tr('随 LazyWhale 提供', 'Comes with LazyWhale') : tr('外部', 'Added'))],
    [tr('进程', 'Process'), h && (h.pid ? `${h.process} (${h.pid})` : h.process)], [tr('权限', 'Permissions'), list(h?.permissions)],
    [tr('提供给会话的工具', 'Tools for sessions'), list(p.tools)], [tr('卡片', 'Cards'), list(p.cards)], [tr('接口', 'Commands'), list(p.offers)],
    [tr('设置文件', 'Settings file'), p.settingsFile && home(p.settingsFile)],
  ] as [string, string | null | undefined][]).filter(([, v]) => v);
  return (
    <details className="plug-more set-card">
      <summary>{tr('技术细节', 'Technical details')}</summary>
      <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {h && <p className="dim small">{tr('它在独立的插件进程中运行，出错不会影响 LazyWhale。', 'It runs in a separate plugin process, so an error in it does not affect LazyWhale.')}</p>}
      {h?.lastError && <p className="small">{tr('最近一次出错（已隔离）：', 'Its last error (contained): ')}<Value text={h.lastError} /></p>}
      {h && p.on && p.state !== 'off' && <button type="button" className="btn sm" disabled={busy} onClick={() => void act(() => api.restartPlugin(p.id), tr('已重新启动', 'Restarted'))}>{tr('重启这个插件', 'Restart this plugin')}</button>}
    </details>
  );
}

/** Said on a plugin's page while it is off, when more needs saying than that. */
const OFF: Record<string, () => string> = { 'lazywhale.history': () => tr('当前已关闭：对话仍会照常保存，只是不能在这里查看和导出。', 'It is off: conversations are still kept, but you cannot read or export them here.') };

/** `bare`: the body draws its own cards. */
export function PluginPage({ p, body, bare }: { p: PluginInfo; body?: ReactNode; bare?: boolean }) {
  const { busy, act } = useAct();
  const bad = trouble(p);
  const runs = p.state === 'running';
  return (
    <>
      <header className="set-head">
        <SettingsIcon id={sectionOf(p)} big />
        <div><h1 id="set-h" className="set-h">{nameOf(p)}</h1><p className="set-intro">{tr(p.description.zh, p.description.en)}</p></div>
        <div className="set-state"><Status p={p} /><PluginSwitch p={p} /></div>
      </header>
      {bad && (
        <div className="plug-bad" role="alert">
          <span>{tr('启动失败：', 'It did not start: ')}{bad}</span>
          {p.state === 'failed' && p.hosted && <button type="button" className="btn sm" disabled={busy} onClick={() => void act(() => api.restartPlugin(p.id))}>{tr('重试', 'Try again')}</button>}
        </div>
      )}
      {!p.on && !p.core && <p className="dim">{OFF[p.id]?.() ?? tr('当前已关闭，未加载。开启后可以在这里设置。', 'It is off and not loaded. Turn it on to set it up here.')}</p>}
      {runs && body && <div className={bare ? 'set-bare' : 'set-card'}>{body}</div>}
      {runs && p.agents?.map((a) => <AgentUsage key={a.id} id={a.id} />)}
      {p.on && !!p.settings?.length && <div className="set-card"><SettingsForm p={p} /></div>}
      <Details p={p} />
    </>
  );
}
