import { useNavigate } from '@tanstack/react-router';
import { tr } from '../lib/i18n';
import { usePluginState } from '../queries';
import { useUi } from '../store';

export const FEEDBACK = 'lazywhale.feedback';
/** Whether the button that leads there (the foot of the left column, Side.tsx) shows: while the plugin is on. Until the list is read it stays away, so it never flashes. */
export const useFeedbackOn = () => usePluginState(FEEDBACK) === 'running';

/** Back to the page the button was pressed on. */
export function FeedbackBack() {
  const nav = useNavigate(), from = useUi((s) => s.beforeFeedback) ?? '/';
  return (
    <button type="button" className="fb-back" aria-label={tr('settings.back')} title={tr('settings.back')} onClick={() => void nav({ to: from })}>
      <svg viewBox="0 0 24 24" width="1.125rem" height="1.125rem" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M19 12H5M11 6l-6 6 6 6" /></svg>
    </button>
  );
}
