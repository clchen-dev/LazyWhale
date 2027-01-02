import { useSnapshot } from '../queries';
import { askAbout, useUi } from '../store';
import { tr } from '../lib/i18n';
import { useWaitCounts } from '../components/Board';
import { WhaleChat } from '../components/Chat';
import { NoAiNotice } from '../components/GuideButton';
import { useChatRead } from '../routes/Inbox';
import { Loading, PhonePage, useGo } from './Shell';

/** The main chat. What waits is one line that leads to its own page: cards are for a whole screen. */
export function ChatPage() {
  const { data } = useSnapshot();
  const asking = useUi((s) => s.asking);
  const waiting = useWaitCounts().block;
  const go = useGo();
  useChatRead();
  return (
    <PhonePage title="LazyWhale" still>
      {data ? <WhaleChat notice={<NoAiNotice />} entries={data.dispatch} quote={asking} onClearQuote={() => askAbout(null)}
        waiting={waiting > 0 && <button type="button" className="ph-waiting" onClick={() => go('/waiting')}><span>{tr('phoneView.nNeedYou', { n: waiting })}</span><span aria-hidden>›</span></button>} /> : <Loading />}
    </PhonePage>
  );
}
