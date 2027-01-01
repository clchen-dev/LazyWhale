// The autopilot switch (app/server/src/autoRules.ts `pilot`): on, GitHub work and command-line writes to outside APIs go
// out with no card. It stands on the page where the cards wait, and in the settings: beside its line in the list and on
// its own page. It is a part of the action gate, not a plugin: a plugin may only stop a write, never let one through.
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { Row, Switch } from './SettingsRow';
import { Link } from '@tanstack/react-router';

export function useAutopilot() {
  const on = !!useSnapshot().data?.status.auto?.pilot;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    if (!on && !confirm(tr(
      '开启自动驾驶？\n\n以下操作将不再请你批准，直接执行：推送到普通分支，创建和修改 PR，在 PR 和 issue 中评论与评审，通过命令行写入外部接口。\n\n以下操作仍需你批准：推送主干或发布分支、强制推送（force push）、批准他人的 PR、修改仓库设置，以及 Slack、邮件、Jira 和文档。\n\n已经在等你批准的卡片不受影响，仍由你决定。',
      'Turn on Autopilot?\n\nGoes out with no card: pushes to ordinary branches, opening and editing PRs, comments and reviews on PRs and issues, command-line writes to outside APIs.\n\nStill yours: pushes to a trunk or release branch, force pushes, approving a PR, repository settings, Slack, mail, Jira, documents.\n\nCards that already wait are still yours to approve.'))) return;
    setBusy(true);
    try {
      await api.setAutoRule('autopilot', !on);
      toast(on ? tr('自动驾驶已关闭：所有对外操作都需要你批准', 'Autopilot is off: outgoing actions wait for you') : tr('自动驾驶已开启', 'Autopilot is on'));
      void qc.invalidateQueries({ queryKey: ['auto-rules'] }); void qc.invalidateQueries({ queryKey: ['snapshot'] });
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return { on, busy, flip };
}

/** With its name, above the waiting cards. */
export function Autopilot() {
  const { on, busy, flip } = useAutopilot();
  return (
    <label className={`switch small pilot ${on ? 'on' : ''}`} title={tr('开启后，GitHub 操作和命令行写入无需批准，直接执行。每次执行都会留下记录。', 'On, GitHub work and command-line writes go out with no card. Each one is kept on record.')}>
      <span>{tr('自动驾驶', 'Autopilot')}</span>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} aria-label={tr('自动驾驶', 'Autopilot')} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
    </label>
  );
}

/** The switch alone, where its name already stands (the settings). */
export function AutopilotSwitch() {
  const { on, busy, flip } = useAutopilot();
  return <Switch on={on} disabled={busy} label={tr('自动驾驶', 'Autopilot')} onFlip={() => void flip()} />;
}

/** Settings → Autopilot: what goes out with no card, then what LazyWhale does by itself (`tasks`, a row with its own switch each). */
export function AutopilotPage({ tasks }: { tasks: ReactNode }) {
  return (
    <>
      <section className="plug-group">
        <h3 className="set-group-h">{tr('对外操作', 'Outgoing actions')}</h3>
        <div className="set-card">
          <Row label={tr('GitHub 和命令行操作免批准', 'GitHub and command line without asking')} hint={tr('与左侧列表中的开关是同一个。', 'The same switch as in the list on the left.')}><AutopilotSwitch /></Row>
          <Row label={tr('开启后直接执行', 'When on, goes out with no card')} hint={tr('推送到普通分支；创建和修改 PR；在 PR 和 issue 中评论与评审；通过命令行写入外部接口。', 'Pushes to ordinary branches; opening and editing PRs; comments and reviews on PRs and issues; command-line writes to outside APIs.')} />
          <Row label={tr('仍需你批准', 'Still waits for you')} hint={tr('推送主干或发布分支、强制推送（force push）、批准他人的 PR、修改仓库设置，以及 Slack、邮件、Jira 和文档。', 'Pushes to a trunk or release branch, force pushes, approving a PR, repository settings, Slack, mail, Jira, documents.')} />
          <Row label={tr('执行记录与细分规则', 'What went out, and finer rules')} hint={tr('查看每一次自动执行的操作，或只放行某一类。', 'See each write that went out by itself, or let through only one kind.')}>
            <Link to="/settings/$section" params={{ section: 'auto' }} className="btn sm">{tr('前往', 'Open')}</Link>
          </Row>
        </div>
      </section>
      <section className="plug-group">
        <h3 className="set-group-h">{tr('自动处理的事项', 'Done by itself')}</h3>
        <p className="dim small set-group-p">{tr('每一项单独开关，与上面的总开关无关。', 'Each one has its own setting; the switch above does not change them.')}</p>
        <div className="set-card">{tasks}</div>
      </section>
    </>
  );
}
