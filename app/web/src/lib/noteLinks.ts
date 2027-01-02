// Where a click on a desktop notification goes (lib/notify.ts), in the full page and in the phone's.
import type { AnyRouter } from '@tanstack/react-router';
import { withBase } from './base';
import { onNoteClick } from './notify';
import { pageOf } from './pages';
import { taskSeg } from './taskPath';

export const followNotes = (router: AnyRouter) => onNoteClick((l) => router.history.push(withBase(
  l.page === 'task' ? `/task/${encodeURIComponent(taskSeg(l.id))}`
    : l.page === 'settings' ? `/settings/${l.section}`
    : l.page === 'machine' ? '/settings/machine'
    : `${pageOf(l.tab) ?? '/'}${l.task ? `?task=${encodeURIComponent(l.task)}` : ''}`)));
