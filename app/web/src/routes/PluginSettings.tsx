// Settings → Plugins: every plugin with its switch, and a page of its own for each (/settings/<its short name>). The
// switch works at once (app/server/src/core/extensions.ts setPluginOn). A plugin's own settings are drawn from its manifest
// (contributes.settings), so a plugin needs no code here; `body` is for the few that show more (voice, pets).
import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { PluginInfo, PluginSetting } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { home } from '../lib/format';
import { tr, pick } from '../lib/i18n';
import { SettingsIcon } from '../components/SettingsIcon';
import { Row, Switch, Value } from '../components/SettingsRow';
import { AgentUsage } from '../components/AgentUsage';
import { PluginUsageList } from '../components/PluginUsageList';
import { Logs } from '../components/Logs';
import { PluginSearch } from '../components/PluginSearch';
import { composing } from '../lib/composing';

/** Plugins whose page has more than their manifest's settings (Settings.tsx BODY). */
const WITH_BODY = ['pets', 'voice', 'cron', 'history', 'mobile', 'tailscale'];

/** The plugins the page shows: not those on their way out, nor the message watcher, which has a page of its own (Watches.tsx). */
export const usePlugins = () => useQuery({ queryKey: ['plugins'], queryFn: api.plugins, staleTime: 30_000 }).data?.filter((p) => !p.retiring && p.id !== 'watchers');
/** Its part of the address. */
export const sectionOf = (p: PluginInfo) => p.id.replace(/^lazywhale\./, '');
/** Lets tasks run on another agent: it stands on the Models page (Models.tsx), not among the plugins. */
export const isAgent = (p: PluginInfo) => !!p.agents?.length;
/** Has its place on another page: an agent under Models, an app under Connectors. An app's plugin that is off stays listed, or nothing could turn it on again. */
export const elsewhere = (p: PluginInfo) => isAgent(p) || (!!p.connectors?.length && p.on);
export const nameOf = (p: PluginInfo) => pick(p.name);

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
  return <Switch on={p.on} disabled={busy} label={nameOf(p)} onFlip={(on) => void act(() => api.setPluginOn(p.id, on), on ? tr('pluginSettings.isOn', { plugin: nameOf(p) }) : tr('pluginSettings.isOff', { plugin: nameOf(p) }))} />;
}

/** On, off or in trouble, in words beside the page's name. */
function Status({ p }: { p: PluginInfo }) {
  if (trouble(p)) return <span className="set-status bad">{tr('pluginSettings.didNotStart')}</span>;
  if (p.core) return <span className="set-status on" title={tr('pluginSettings.partOfLazywhaleIt')}>{tr('pluginSettings.builtInAlwaysOn')}</span>;
  if (needs(p)) return <span className="set-status need">{tr('pluginSettings.needsYou')}</span>;
  return p.on ? <span className="set-status on">{tr('pluginSettings.on')}</span> : <span className="set-status">{tr('common.off')}</span>;
}

/** Why one that is on does not run. */
export const trouble = (p: PluginInfo) => (p.on || p.core) && p.state !== 'running' && p.error ? p.error : null;

/** What one that runs still needs from the user. */
const needs = (p: PluginInfo) => (p.on && p.state === 'running' ? p.needs : null) || null;

/** `tools`: the parts of LazyWhale that stand among the plugins; `place`: the order of both (Settings.tsx). */
export function Plugins({ tools, place }: { place: (id: string) => number; tools: { id: string; name: string; intro: string; Flip?: () => ReactNode }[] }) {
  const all = usePlugins(), list = all?.filter((p) => !elsewhere(p));
  if (!list) return <p className="dim small">{tr('common.loading2')}</p>;
  type Line = { id: string; name: string; hint: ReactNode; open: string; flip: ReactNode; flips: boolean };
  const lines: Line[] = [
    ...tools.map((t): Line => ({ id: t.id, name: t.name, hint: t.intro, open: tr('common.settings'), flip: t.Flip && <t.Flip />, flips: !!t.Flip })),
    ...list.map((p): Line => ({
      id: sectionOf(p), name: nameOf(p), flips: !p.core, flip: <PluginSwitch p={p} />,
      open: p.settings?.length || WITH_BODY.includes(sectionOf(p)) ? tr('common.settings') : tr('common.details'),
      hint: <>
        {pick(p.description)}
        {trouble(p) && <><br /><span className="bad">{tr('pluginSettings.itDidNotStart')}{trouble(p)}</span></>}
        {needs(p) && <><br /><span className="need">{needs(p)}</span></>}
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
      {group(tr('common.alwaysOn'), lines.filter((l) => !l.flips))}
      {group(tr('pluginSettings.onOrOffAs'), lines.filter((l) => l.flips))}
      <PluginSearch have={all ?? []} />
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
    <input className="set-in" type={d.type} value={v ?? String(d.value)} disabled={disabled} aria-label={pick(d.title)}
      {...(d.type === 'number' ? { min: d.min, max: d.max } : { placeholder: d.placeholder && pick(d.placeholder) })}
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter' && !composing(e.nativeEvent)) commit(); }} />
  );
}

/** A plugin's own settings, as its manifest lists them. */
function SettingsForm({ p }: { p: PluginInfo }) {
  const { busy, act } = useAct();
  return (p.settings ?? []).map((d) => {
    const save = (v: string | number | boolean) => void act(() => api.setPluginSettings(p.id, { [d.key]: v }));
    const title = pick(d.title);
    return (
      <Row key={d.key} label={title} hint={d.description && pick(d.description)}>
        {d.type === 'boolean' ? <Switch on={d.value} disabled={busy} label={title} onFlip={save} />
          : d.type === 'choice' ? <select value={d.value} disabled={busy} aria-label={title} onChange={(e) => save(e.target.value)}>{d.options.map((o) => <option key={o.value} value={o.value}>{pick(o.label)}</option>)}</select>
          : <Typed d={d} disabled={busy} save={save} />}
      </Row>
    );
  });
}

/** Folded away until it is asked for; what is inside loads then. */
function More({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="plug-more set-card" onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{title}</summary>{open && children}</details>;
}

function Details({ p }: { p: PluginInfo }) {
  const { busy, act } = useAct();
  const h = p.hosted;
  const list = (l: string[] | undefined) => (l?.length ? l.join(tr('common.and')) : null);
  const rows = ([
    [tr('pluginSettings.id'), p.id], [tr('common.version'), h?.version], [tr('pluginSettings.from'), h && (h.builtIn ? tr('pluginSettings.comesWithLazywhale') : tr('pluginSettings.added'))],
    [tr('common.process'), h && (h.pid ? `${h.process} (${h.pid})` : h.process)], [tr('pluginSettings.permissions'), list(h?.permissions)],
    [tr('pluginSettings.toolsForSessions'), list(p.tools)], [tr('pluginSettings.cards'), list(p.cards)], [tr('pluginSettings.commands'), list(p.offers)],
    [tr('pluginSettings.settingsFile'), p.settingsFile && home(p.settingsFile)],
  ] as [string, string | null | undefined][]).filter(([, v]) => v);
  return (
    <details className="plug-more set-card">
      <summary>{tr('pluginSettings.technicalDetails')}</summary>
      <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {h && <p className="dim small">{tr('pluginSettings.itRunsInA')}</p>}
      {h?.lastError && <p className="small">{tr('pluginSettings.itsLastErrorContained')}<Value text={h.lastError} /></p>}
      {h && p.on && p.state !== 'off' && <button type="button" className="btn sm" disabled={busy} onClick={() => void act(() => api.restartPlugin(p.id), tr('pluginSettings.restarted'))}>{tr('pluginSettings.restartThisPlugin')}</button>}
    </details>
  );
}

/** Said on a plugin's page while it is off, when more needs saying than that. */
const OFF: Record<string, () => string> = { 'lazywhale.history': () => tr('pluginSettings.itIsOffConversations'), 'lazywhale.mobile': () => tr('pluginSettings.itIsOffMobile'), 'lazywhale.tailscale': () => tr('pluginSettings.itIsOffPhone'), 'lazywhale.feedback': () => tr('feedback.itIsOffTheMainChat') };

/** `bare`: the body draws its own cards. */
export function PluginPage({ p, body, bare }: { p: PluginInfo; body?: ReactNode; bare?: boolean }) {
  const { busy, act } = useAct();
  const bad = trouble(p);
  const runs = p.state === 'running';
  return (
    <>
      <header className="set-head">
        <SettingsIcon id={sectionOf(p)} big />
        <div><h1 id="set-h" className="set-h">{nameOf(p)}</h1><p className="set-intro">{pick(p.description)}</p></div>
        <div className="set-state"><Status p={p} /><PluginSwitch p={p} /></div>
      </header>
      {bad && (
        <div className="plug-bad" role="alert">
          <span>{tr('pluginSettings.itDidNotStart')}{bad}</span>
          {p.state === 'failed' && p.hosted && <button type="button" className="btn sm" disabled={busy} onClick={() => void act(() => api.restartPlugin(p.id))}>{tr('common.tryAgain')}</button>}
        </div>
      )}
      {needs(p) && <div className="plug-bad need" role="status"><span>{needs(p)}</span></div>}
      {!p.on && !p.core && <p className="dim">{OFF[p.id]?.() ?? tr('pluginSettings.itIsOffAnd')}</p>}
      {runs && body && <div className={bare ? 'set-bare' : 'set-card'}>{body}</div>}
      {runs && p.agents?.map((a) => <AgentUsage key={a.id} id={a.id} />)}
      {p.on && !!p.settings?.length && <div className="set-card"><SettingsForm p={p} /></div>}
      {p.hosted && <More title={tr('pluginUsage.title')}><PluginUsageList id={p.id} /></More>}
      {p.hosted && <More title={tr('logs.title')}><Logs from={p.id} /></More>}
      <Details p={p} />
    </>
  );
}
