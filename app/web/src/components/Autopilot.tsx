// The autopilot switch (app/server/src/autoRules.ts `pilot`): on, GitHub work and command-line writes to outside APIs go
// out with no card. It stands on the page where the cards wait, and in the settings: beside its line in the list and on
// its own page. It is a part of the action gate, not a plugin: a plugin may only stop a write, never let one through.
import { useState } from 'react';
import { NEVER_RUN_MAX, OWN_RULES_MAX } from '@ws/shared';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { useForm } from '../lib/drafts';
import { AskFirst } from './AskFirst';
import { Row, Switch } from './SettingsRow';
import { Link } from '@tanstack/react-router';

export function useAutopilot() {
  const on = !!useSnapshot().data?.status.auto?.pilot;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    if (!on && !await confirmed(tr('autopilot.turnOnAutopilotGoes'), { yes: tr('cron.turnOn') })) return;
    setBusy(true);
    try {
      await api.setAutoRule('autopilot', !on);
      toast(on ? tr('autopilot.autopilotIsOffOutgoing') : tr('autopilot.autopilotIsOn'));
      void qc.invalidateQueries({ queryKey: ['auto-rules'] }); void qc.invalidateQueries({ queryKey: ['snapshot'] });
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return { on, busy, flip };
}

/** With its name, above the waiting cards. */
export function Autopilot() {
  const { on, busy, flip } = useAutopilot();
  return (
    <label className={`switch small pilot ${on ? 'on' : ''}`} title={tr('autopilot.onGithubWorkAnd')}>
      <span>{tr('common.autopilot')}</span>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} aria-label={tr('common.autopilot')} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
    </label>
  );
}

/** The switch alone, where its name already stands (the settings). */
export function AutopilotSwitch() {
  const { on, busy, flip } = useAutopilot();
  return <Switch on={on} disabled={busy} label={tr('common.autopilot')} onFlip={() => void flip()} />;
}

/** What the tasks do by themselves: start the reply to a direct question, take messages from each other. */
function TaskSwitch({ of, label }: { of: 'autoReply' | 'sessionMessages'; label: string }) {
  const on = !!useSnapshot().data?.settings[of];
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try { await api.setSettings({ [of]: !on }); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <Switch on={on} disabled={busy} label={label} onFlip={() => void flip()} />;
}

/** What holds for every task, in the user's own words, and the commands no session may run. */
function OwnRules() {
  const s = useSnapshot().data?.settings;
  const [f, change, drop] = useForm('own-rules', { rules: s?.ownRules ?? '', commands: (s?.neverRun ?? []).join('\n') });
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  const commands = f.commands.split('\n').map((c) => c.trim()).filter(Boolean);
  const same = f.rules.trim() === s.ownRules && commands.join('\n') === s.neverRun.join('\n');
  const save = async () => {
    setBusy(true);
    try { await api.setSettings({ ownRules: f.rules, neverRun: commands }); drop(); toast(tr('autopilot.rulesSaved')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <section className="plug-group">
      <h3 className="set-group-h">{tr('autopilot.ownRules')}</h3>
      <div className="set-card own-rules">
        <label><span className="set-label">{tr('autopilot.whatEverySessionFollows')}</span><span className="set-hint">{tr('autopilot.whatEverySessionFollowsAbout')}</span>
          <textarea rows={3} maxLength={OWN_RULES_MAX} value={f.rules} placeholder={tr('autopilot.ownRulesExample')} onChange={(e) => change({ rules: e.target.value })} /></label>
        <label><span className="set-label">{tr('autopilot.neverRun')}</span><span className="set-hint">{tr('autopilot.neverRunAbout')}</span>
          <textarea rows={Math.min(8, Math.max(3, f.commands.split('\n').length))} className="mono" spellCheck={false} value={f.commands} placeholder="terraform apply" onChange={(e) => change({ commands: e.target.value })} /></label>
        {commands.length > NEVER_RUN_MAX && <p className="small cron-bad" role="alert">{tr('autopilot.tooManyCommands', { max: NEVER_RUN_MAX })}</p>}
        <div className="btns">
          <button type="button" className="btn you" disabled={busy || same || commands.length > NEVER_RUN_MAX} onClick={() => void save()}>{tr('common.save')}</button>
          {!same && <button type="button" className="btn quiet" onClick={drop}>{tr('common.cancel')}</button>}
        </div>
      </div>
    </section>
  );
}

/** Settings → Autopilot: what goes out with no card, then what LazyWhale does by itself (`tasks`, a row with its own switch each). */
export function AutopilotPage() {
  return (
    <>
      <AskFirst />
      <section className="plug-group">
        <h3 className="set-group-h">{tr('common.outgoingActions')}</h3>
        <div className="set-card">
          <Row label={tr('autopilot.githubAndCommandLine')} hint={tr('autopilot.theSameSwitchAs')}><AutopilotSwitch /></Row>
          <Row label={tr('autopilot.whenOnGoesOut')} hint={tr('autopilot.pushesToOrdinaryBranches')} />
          <Row label={tr('autopilot.stillWaitsForYou')} hint={tr('autopilot.pushesToATrunk')} />
          <Row label={tr('autopilot.whatWentOutAnd')} hint={tr('autopilot.seeEachWriteThat')}>
            <Link to="/settings/$section" params={{ section: 'auto' }} className="btn sm">{tr('common.open')}</Link>
          </Row>
        </div>
      </section>
      <OwnRules />
      <section className="plug-group">
        <h3 className="set-group-h">{tr('autopilot.tasks')}</h3>
        <div className="set-card">
          <Row label={tr('autopilot.startReplies')} hint={tr('autopilot.aDirectQuestionStarts')}><TaskSwitch of="autoReply" label={tr('autopilot.startReplies')} /></Row>
          <Row label={tr('autopilot.sessionMessages')} hint={tr('autopilot.sessionMessagesAbout')}><TaskSwitch of="sessionMessages" label={tr('autopilot.sessionMessages')} /></Row>
        </div>
      </section>
    </>
  );
}
