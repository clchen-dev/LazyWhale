import { useEffect } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { tr } from '../lib/i18n';
import { usePluginState } from '../queries';
import { toast } from '../store';
import { Row } from './SettingsRow';

export const GUIDE = 'lazywhale.guide';
/** The way back into the setup guide (routes/Guide.tsx), while its plugin is on. `fresh`: also from the start, as if LazyWhale were new. */
export function GuideRow({ fresh }: { fresh?: boolean }) {
  const nav = useNavigate(), qc = useQueryClient();
  if (usePluginState(GUIDE) !== 'running') return null;
  return (
    <Row label={tr('guide.setupGuide')} hint={fresh ? <>{tr('guide.openAgainHint')}<br />{tr('guide.fromTheStartHint')}</> : tr('guide.openAgainHint')}>
      {fresh && <button type="button" className="btn sm quiet" onClick={() => void api.guideAgain().then(() => { qc.setQueryData(['guide-first'], { first: true }); return nav({ to: '/guide' }); }).catch((e) => toast(errorText(e), true))}>{tr('guide.fromTheStart')}</button>}
      <Link to="/guide" className="btn sm">{tr('guide.open')}</Link>
    </Row>
  );
}

/** Above the message box while nothing here could answer. `here`: this page can open the guide (the phone's cannot). */
export function NoAiNotice({ here }: { here?: boolean }) {
  const guide = usePluginState(GUIDE) === 'running';
  const { data } = useQuery({ queryKey: ['ai-works'], queryFn: api.aiWorks, staleTime: 20_000, refetchOnWindowFocus: true, refetchInterval: (q) => (q.state.data?.works === false ? 15_000 : false) });
  if (data?.works !== false) return null;
  return (
    <div className="no-ai" role="status"><span>{tr('guide.nothingToAnswer')}{!here && ` ${tr('guide.openItOnTheMac')}`}</span>
      {here && (guide ? <Link to="/guide" className="btn sm">{tr('guide.setUp')}</Link> : <Link to="/settings/$section" params={{ section: 'models' }} className="btn sm">{tr('guide.setUp')}</Link>)}</div>
  );
}

/** A new LazyWhale opens the guide by itself, and so does one where nothing can do any work (app/server/src/core/guide.ts `guideFirst`). */
export function useGuideFirst(there: boolean) {
  const nav = useNavigate(), first = useQuery({ queryKey: ['guide-first'], queryFn: api.guideFirst, staleTime: Infinity, retry: 1 }).data?.first;
  useEffect(() => { if (first && !there) void nav({ to: '/guide', replace: true }); }, [first, there, nav]);
}
