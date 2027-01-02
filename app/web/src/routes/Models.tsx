import { ModelPick } from '../components/ModelPick';
// Settings → Models: every coding agent a task can run on, in one list (docs/MODEL-ACCESS.md). Claude Code runs from the core and
// is always there; the others come from plugins that provide an executor, each with its own switch here.
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ExecutorInfo, PluginInfo } from '@ws/shared';
import { api, errorText } from '../api';
import { useExecutors, usePluginState } from '../queries';
import { ModelApis } from '../components/ModelApis';
import { UsageLine } from '../components/AgentUsage';
import { tr, pick } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { SettingsIcon } from '../components/SettingsIcon';
import { Row, Switch } from '../components/SettingsRow';
import { toast } from '../store';
import { GUIDE, GuideRow } from '../components/GuideButton';
import { PluginSwitch, isAgent, sectionOf, trouble, usePlugins } from './PluginSettings';

/** What the settings' search finds this page by. */
export const modelsWords = () => 'Claude Code Codex OpenCode Go DeepSeek free 免费 AI agent API key OpenAI Anthropic Gemini Grok Kimi Qwen 通义千问 MiniMax GLM 智谱 OpenRouter Ollama LM Studio';

/** The one choice: what does the work, for every task. */
export function InUseNow() {
  const qc = useQueryClient(), key = ['in-use'];
  const { data: d, isError } = useQuery({ queryKey: key, queryFn: api.inUse, staleTime: 10_000 });
  // Chosen in the list and not saved: work is still under way on the other one, so a slip of the hand must cost nothing.
  const [busy, setBusy] = useState(false), [next, setNext] = useState<string | null>(null);
  const save = async (x: { id?: string; auto?: boolean }) => {
    setBusy(true);
    try {
      const now = await api.setInUse(x);
      qc.setQueryData(key, now);
      if (x.id) setNext(null);
      if (x.id) toast(tr('models.nowInUse', { title: now.choices.find((c) => c.id === now.id)?.title ?? '' }));
    } catch (e) { toast(errorText(e), true); void qc.invalidateQueries({ queryKey: key }); } finally { setBusy(false); }
  };
  const at = d?.choices.find((c) => c.id === d.id), nothing = !!d && d.choices.every((c) => c.problem && !c.answers);
  const picked = next !== null && next !== d?.id ? d?.choices.find((c) => c.id === next) : undefined;
  return (
    <section className="plug-group">
      <div className="set-card">
        <Row label={tr('models.inUse')} hint={<>{picked ? <b>{tr('models.notSavedYet', { now: at?.title ?? '', next: picked.title })}</b> : tr('models.everyTaskFollows')}{at?.answers ? <><br />{tr('guide.withoutOpencode')}</> : at?.problem && <><br /><span className="bad">{nothing ? tr('guide.nothingToAnswer') : at.problem}</span></>}{isError && <><br /><span className="bad">{tr('models.cannotBeRead')}</span></>}</>}>
          <select value={picked ? picked.id : at && !nothing ? d!.id : ''} disabled={!d || busy} aria-label={tr('models.inUse')} onChange={(e) => setNext(e.target.value)}>
            {(!at || nothing) && <option value="">{!d ? tr('common.checking') : nothing ? tr('guide.nothingConnected') : tr('models.cannotBeUsedNow')}</option>}
            {d?.choices.map((c) => <option key={c.id} value={c.id} disabled={!!c.problem && !c.answers && (nothing || c.id !== d.id)}>{c.title}{c.model ? ` · ${c.model}` : ''}{c.problem ? ` (${tr(c.answers ? 'models.onlyAnswers' : 'models.notReady')})` : ''}</option>)}
          </select>
          {picked && <button type="button" className="btn on sm" disabled={busy} onClick={() => void save({ id: picked.id })}>{tr('common.save')}</button>}
          {picked && <button type="button" className="btn sm" disabled={busy} onClick={() => setNext(null)}>{tr('common.cancel')}</button>}
        </Row>
        <Row label={tr('models.changeByItself')} hint={tr('models.changeByItselfHint')}>
          <Switch on={!!d?.auto} disabled={!d || busy} label={tr('models.changeByItself')} onFlip={(auto) => void save({ auto })} />
        </Row>
      </div>
    </section>
  );
}

/** An agent that is not set up is no fault: another one may be all the user wants. Red is for one that should work. */
function ClaudeRow({ problem, setup }: { problem: string | null; setup: boolean }) {
  const { data: d, isError } = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000 });
  const guide = usePluginState(GUIDE) === 'running';
  const n = d?.list.length ?? 0, out = d?.list.filter((a) => !a.signedIn).length ?? 0;
  const state = problem ? problem : isError ? tr('models.theAccountsCannotBe') : !d ? tr('common.checking')
    : n === 0 ? tr('models.noAccountSignedIn')
      : tr('models.accountOneOtherTo', { n, out, hasOut: !!out });
  return (
    <Row label={<span className="plug-name"><SettingsIcon id="claude" />Claude Code</span>} hint={<>
      <span className={(problem ? !setup : out) ? 'bad' : undefined}>{state}</span><br />{tr('guide.aboutClaude')}
    </>}>
      <ModelPick agent="claude" />
      {problem && guide && <Link to="/guide" className="btn sm">{tr('guide.setUp')}</Link>}
      <Link to="/settings/$section" params={{ section: 'accounts' }} className="btn sm">{tr('models.accountsAndUsage')}</Link>
    </Row>
  );
}

/** `second`: another way to use the same plugin, whose switch is on the row before. */
function AgentRow({ id, p, title, second, e, asking, again }: { id: string; p: PluginInfo; second: boolean; title: string; e: ExecutorInfo | undefined; asking: boolean; again: () => void }) {
  const guide = usePluginState(GUIDE) === 'running', [leaving, setLeaving] = useState(false);
  const signOut = async () => {
    if (!await confirmed(tr('models.signOutOf', { title, who: e?.who ?? '' }), { yes: tr('models.signOut'), bad: true })) return;
    setLeaving(true);
    try { await api.guideDo(id, 'sign-out'); } catch (x) { toast(errorText(x), true); } finally { setLeaving(false); again(); }
  };
  const bad = trouble(p) ?? (p.on ? e?.problem : null);
  const state = !p.on ? tr('common.off') : asking ? tr('common.checking') : bad ?? (e ? tr('models.readyOther', { version: e.version ? e.version : '', hasVersion: !!e.version }) + (e.free ? ` · ${tr('guide.freeModels')}` : '') + (e.who ? ` · ${e.who}` : '') : tr('models.cannotBeUsedNow'));
  return (
    <Row label={<span className="plug-name"><SettingsIcon id={sectionOf(p)} />{title}</span>} hint={<>
      <span className={bad && !asking && !e?.setup ? 'bad' : undefined}>{state}</span>{p.on && !bad && e && <UsageLine id={e.id} />}<br />{id === 'opencode-go' ? tr('guide.aboutOpencodeGo') : id === 'opencode' ? tr('guide.aboutOpencode') : pick(p.description)}
    </>}>
      {p.on && <ModelPick agent={id} />}
      {p.on && (bad || !e) && <button type="button" className="btn sm" disabled={asking} onClick={again}>{tr('common.checkAgain')}</button>}
      {p.on && bad && !asking && guide && <Link to="/guide" className="btn sm">{tr('guide.setUp')}</Link>}
      {p.on && !bad && !asking && e?.free && !e.who && guide && <Link to="/guide" className="btn sm">{tr('guide.signIn')}</Link>}
      {p.on && !bad && e?.who && <button type="button" className="btn sm quiet" disabled={asking || leaving} onClick={() => void signOut()}>{tr('models.signOut')}</button>}
      {!second && <Link to="/settings/$section" params={{ section: sectionOf(p) }} className="btn sm quiet">{p.settings?.length ? tr('common.settings') : tr('common.details')}</Link>}
      {!second && <PluginSwitch p={p} />}
    </Row>
  );
}

export function Models() {
  const agents = usePlugins()?.filter(isAgent);
  const { data, isFetching, refetch } = useExecutors();
  const claude = data?.find((x) => x.id === 'claude');
  // Codex first, then Claude Code, then the others: the order of the choice above too (core/inUse.ts).
  // OpenCode is there twice, on its own models first; switched off, once.
  const rows = (agents ?? []).flatMap((p) => [...p.agents!].sort((a, b) => Number(b.id === 'opencode-go') - Number(a.id === 'opencode-go')).map((a, i) => ({ ...a, p, second: i > 0 })).filter((a) => p.on || !a.second));
  const row = ({ id, title, p, second }: (typeof rows)[number]) => <AgentRow key={id} id={id} p={p} title={title} second={second} e={data?.find((x) => x.id === id)} asking={isFetching} again={() => void refetch()} />;
  return (<>
    <InUseNow />
    <section className="plug-group"><div className="set-bare"><GuideRow /></div></section>
    <section className="plug-group">
      <h3 className="set-group-h">{tr('models.codingAgents')}</h3>
      <div className="set-card">
        {rows.filter((a) => a.id === 'codex').map(row)}
        <ClaudeRow problem={claude?.problem ?? null} setup={!!claude?.setup} />
        {rows.filter((a) => a.id !== 'codex' && a.id !== 'grok').map(row)}
        {rows.filter((a) => a.id === 'grok').map(row)}
      </div>
    </section>
    <ModelApis />
  </>);
}
