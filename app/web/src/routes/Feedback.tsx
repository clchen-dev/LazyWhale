import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { DEV_TAG, FEEDBACK_HOW, type FeedbackHow } from '@ws/shared';
import { api } from '../api';
import { FEEDBACK, FeedbackBack } from '../components/FeedbackButton';
import { ReplyBox } from '../components/ReplyBox';
import { useAbout } from '../components/SettingsRow';
import { TaskLink } from '../components/TaskLink';
import { usePluginState, useSnapshot } from '../queries';
import { tr } from '../lib/i18n';


const KEY = 'lazywhale.feedback.how';
const lastHow = (): FeedbackHow => { try { return FEEDBACK_HOW.find((h) => h === localStorage.getItem(KEY)) ?? 'local'; } catch { return 'local'; } };
const WORDS: Record<FeedbackHow, () => [name: string, about: string]> = {
  local: () => [tr('feedback.changeItHere'), tr('feedback.onlyThisMac')],
  official: () => [tr('feedback.askTheDevelopers'), tr('feedback.anIssueOnGithub')],
  both: () => [tr('feedback.hereFirstThenAsk'), tr('feedback.youHaveItAtOnce')],
};

/** What to change about LazyWhale and who is to do it; the same on the phone (phone/More.tsx). Answered in the main chat. */
export function FeedbackForm() {
  const [how, setHow] = useState(lastHow);
  const nav = useNavigate();
  const issues = useAbout()?.issues;
  const task = useSnapshot().data?.tasks.find((t) => t.tags.includes(DEV_TAG) && t.state !== 'archived' && t.state !== 'dropped');
  const choose = (h: FeedbackHow) => { setHow(h); try { localStorage.setItem(KEY, h); } catch { /* a private window: it holds until the page closes */ } };
  return (
    <div className="fb">
      <p className="fb-intro">{tr('feedback.tellLazywhaleWhat')}</p>
      <h2 className="set-group-h">{tr('feedback.whoDoesIt')}</h2>
      <div className="fb-how" role="radiogroup" aria-label={tr('feedback.whoDoesIt')}>
        {FEEDBACK_HOW.map((h) => {
          const [name, about] = WORDS[h]();
          return (
            <label key={h} className={`acct-mode ${how === h ? 'on' : ''}`}>
              <input type="radio" name="fb-how" checked={how === h} onChange={() => choose(h)} />
              <span><span className="set-label">{name}</span><span className="set-hint">{about}</span></span>
            </label>
          );
        })}
      </div>
      <h2 className="set-group-h">{tr('feedback.whatIsIt')}</h2>
      <ReplyBox draft="feedback" className="wide" minRows={5} autoFocus placeholder={tr('feedback.sayWhatIsWrong')} short={tr('feedback.sayWhatIsWrongShort')}
        onSend={async (text) => { await api.feedback(text, how); void nav({ to: '/' }); }} />
      <div className="fb-foot dim small">
        {task && <p>{tr('feedback.allRequestsGoTo')} <TaskLink id={task.id} /></p>}
        {issues && <p><a className="linky" href={issues} target="_blank" rel="noreferrer">{tr('feedback.seeWhatOthersAsked')}</a></p>}
      </div>
    </div>
  );
}

export const FeedbackOff = () => (
  <p className="empty-note">{tr('feedback.thisPageIsOff')} <Link to="/settings/$section" params={{ section: 'plugins' }} className="linky">{tr('settings.allPlugins')}</Link></p>
);

export function FeedbackPage() {
  const state = usePluginState(FEEDBACK);
  return (
    <main className="main task wide" aria-label={tr('feedback.requestsFeedback')}>
      <header className="page-bar"><FeedbackBack /><h1>{tr('feedback.requestsFeedback')}</h1></header>
      <div className="pane">{state === 'off' || state === 'failed' ? <FeedbackOff /> : <FeedbackForm />}</div>
    </main>
  );
}
