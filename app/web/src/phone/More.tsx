import { Link } from '@tanstack/react-router';
import { useSnapshot } from '../queries';
import { tr } from '../lib/i18n';
import { chooseFullPage } from '../lib/view';
import { MessagesPane } from '../components/Messages';
import { LangSwitch, ThemeSwitch } from '../components/Shell';
import { ConnList, UsagePart } from '../components/Side';
import { useFeedbackOn } from '../components/FeedbackButton';
import { FeedbackForm } from '../routes/Feedback';
import { Notices } from './Notices';
import { Loading, PhonePage } from './Shell';

const FullPage = () => <button type="button" className="btn ph-wide" onClick={() => chooseFullPage(true)}>{tr('phoneView.useTheFullPage')}</button>;

export function MorePage() {
  const feedback = useFeedbackOn();
  const { data } = useSnapshot();
  const access = data?.status.access ?? [], bad = access.filter((a) => a.health.state === 'bad');
  return (
    <PhonePage title={tr('phoneView.more')}>
      <section className="ph-group"><Link to="/inbox" className="ph-row"><span className="ph-row-t"><b>{tr('common.inbox')}</b><small>{tr('phoneView.theMessagesThatCame')}</small></span><span className="ph-go" aria-hidden>›</span></Link>
        {feedback && <Link to="/feedback" className="ph-row"><span className="ph-row-t"><b>{tr('feedback.requestsFeedback')}</b><small>{tr('feedback.askForAChange')}</small></span><span className="ph-go" aria-hidden>›</span></Link>}</section>
      <Notices />
      {data && (
        <section className="ph-group ph-pad">
          <details>
            <summary><b>{tr('side.connections')}</b><span className={bad.length ? 'bad' : 'dim'}>{!access.length ? tr('common.noneYet') : bad.length ? tr('side.inTrouble', { n: bad.length }) : tr('side.ofOk', { ok: access.filter((a) => a.health.state === 'ok').length, n: access.length })}</span></summary>
            <ConnList list={access} />
          </details>
          {bad.length > 0 && <div className="ph-bad"><ConnList list={bad} /></div>}
        </section>
      )}
      {data?.status.claudeUsage && <section className="ph-group ph-pad ph-usage"><UsagePart u={data.status.claudeUsage} /></section>}
      <section className="ph-group ph-pad">
        <div className="ph-set"><span>{tr('shell.theme')}</span><ThemeSwitch /></div>
        <div className="ph-set"><span>{tr('settings.language')}</span><LangSwitch /></div>
      </section>
      <FullPage />
      <p className="dim small ph-foot">{tr('phoneView.theFullPageHas')}</p>
    </PhonePage>
  );
}

export function InboxPage() {
  const { data } = useSnapshot();
  return <PhonePage title={tr('common.inbox')} back="/more">{data ? <div className="ph-inbox"><MessagesPane signals={data.signals} conversations={data.conversations ?? {}} watch={data.watch ?? []} /></div> : <Loading />}</PhonePage>;
}

export const FeedbackPage = () => <PhonePage title={tr('feedback.requestsFeedback')} back="/more"><FeedbackForm /></PhonePage>;

/** An address only the full page has (the settings, what LazyWhale does by itself). */
export function ElsewherePage() {
  return <PhonePage title="LazyWhale" back="/"><p className="empty-note ph-empty">{tr('phoneView.thisIsOnlyOn')}</p><FullPage /></PhonePage>;
}
