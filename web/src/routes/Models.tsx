// Settings → Models: every coding agent a task can run on, in one list. Claude Code runs from the core and
// is always there; the others come from plugins that provide an executor, each with its own switch here.
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { ExecutorInfo, PluginInfo } from '@ws/shared';
import { api } from '../api';
import { useExecutors } from '../queries';
import { ModelApis } from '../components/ModelApis';
import { UsageLine } from '../components/AgentUsage';
import { tr } from '../lib/i18n';
import { SettingsIcon } from '../components/SettingsIcon';
import { Row } from '../components/SettingsRow';
import { PluginSwitch, isAgent, sectionOf, trouble, usePlugins } from './PluginSettings';

/** What the settings' search finds this page by. */
export const modelsWords = () => 'Claude Code Codex AI agent API key OpenAI Anthropic Gemini Grok DeepSeek Kimi Qwen 通义千问 MiniMax GLM 智谱 OpenRouter Ollama LM Studio';

function ClaudeRow() {
  const { data: d, isError } = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000 });
  const n = d?.list.length ?? 0, out = d?.list.filter((a) => !a.signedIn).length ?? 0;
  const state = isError ? tr('无法读取账号。', 'The accounts cannot be read.') : !d ? tr('正在检查…', 'Checking…')
    : n === 0 ? tr('没有已登录的账号；如果使用 API key，则无需处理。', 'No account signed in. With an API key you need nothing here.')
      : tr(`${n} 个账号${out ? `，${out} 个需要重新登录` : '，已登录'}`, `${n} account${n === 1 ? '' : 's'}${out ? `, ${out} to sign in again` : ', signed in'}`);
  return (
    <Row label={<span className="plug-name"><SettingsIcon id="claude" />Claude Code</span>} hint={<>
      <span className={out ? 'bad' : undefined}>{state}</span><br />{tr('懒鲸自己的后台工作也依赖它，所以始终开启。', "LazyWhale's own background work uses it too, so it is always on.")}
    </>}>
      <Link to="/settings/$section" params={{ section: 'accounts' }} className="btn sm">{tr('账号与用量', 'Accounts and usage')}</Link>
    </Row>
  );
}

function AgentRow({ p, title, e, asking, again }: { p: PluginInfo; title: string; e: ExecutorInfo | undefined; asking: boolean; again: () => void }) {
  const bad = trouble(p) ?? (p.on ? e?.problem : null);
  const state = !p.on ? tr('已关闭', 'Off') : asking ? tr('正在检查…', 'Checking…') : bad ?? (e ? tr(`可用${e.version ? ` · ${e.version}` : ''}`, `Ready${e.version ? ` · ${e.version}` : ''}`) : tr('暂不可用', 'Cannot be used now'));
  return (
    <Row label={<span className="plug-name"><SettingsIcon id={sectionOf(p)} />{title}</span>} hint={<>
      <span className={bad && !asking ? 'bad' : undefined}>{state}</span>{p.on && !bad && e && <UsageLine id={e.id} />}<br />{tr(p.description.zh, p.description.en)}
    </>}>
      {p.on && (bad || !e) && <button type="button" className="btn sm" disabled={asking} onClick={again}>{tr('重新检查', 'Check again')}</button>}
      <Link to="/settings/$section" params={{ section: sectionOf(p) }} className="btn sm quiet">{p.settings?.length ? tr('设置', 'Settings') : tr('详情', 'Details')}</Link>
      <PluginSwitch p={p} />
    </Row>
  );
}

export function Models() {
  const agents = usePlugins()?.filter(isAgent);
  const { data, isFetching, refetch } = useExecutors();
  return (<>
    <section className="plug-group">
      <h3 className="set-group-h">{tr('编程 Agent', 'Coding agents')}</h3>
      <div className="set-card">
        <ClaudeRow />
        {(agents ?? []).flatMap((p) => p.agents!.map((a) => <AgentRow key={a.id} p={p} title={a.title} e={data?.find((x) => x.id === a.id)} asking={isFetching} again={() => void refetch()} />))}
      </div>
      <p className="dim small">{tr('接下来支持：OpenCode，然后是 Grok 和 Gemini。', 'Coming next: OpenCode, then Grok and Gemini.')}</p>
    </section>
    <ModelApis />
  </>);
}
