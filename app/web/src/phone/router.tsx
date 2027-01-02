// The phone's pages, at the same addresses as the full page's: / (the main chat) · /waiting · /tasks · /task/$id · /more ·
// /inbox · /feedback. What a phone has no page for (/settings, /background) says so and offers the full page. The types of <Link> and
// useNavigate are the full page's (../router.tsx), so the shared parts are used as they are.
import { createRootRoute, createRoute, createRouter, lazyRouteComponent } from '@tanstack/react-router';
import { BASE } from '../lib/base';
import { followNotes } from '../lib/noteLinks';
import { taskOfSeg, taskSeg } from '../lib/taskPath';
import { fixAddress } from '../lib/view';
import { ChatPage } from './Chat';
import { ElsewherePage, FeedbackPage, InboxPage, MorePage } from './More';
import { NeedsYouPage, ReadPage } from './NeedsYou';
import { PhoneShell } from './Shell';
import { TasksPage } from './Tasks';

const root = createRootRoute({ component: PhoneShell, notFoundComponent: ElsewherePage });
const at = (path: string, component: () => React.ReactNode) => createRoute({ getParentRoute: () => root, path, component });
const task = createRoute({
  getParentRoute: () => root, path: '/task/$id',
  params: { parse: (p) => ({ id: taskOfSeg(p.id) }), stringify: (p) => ({ id: taskSeg(p.id) }) },
  component: lazyRouteComponent(() => import('./Task'), 'PhoneTask'),
});

fixAddress();

export const router = createRouter({
  routeTree: root.addChildren([at('/', ChatPage), at('/waiting', NeedsYouPage), at('/waiting/$item', ReadPage), at('/tasks', TasksPage), at('/more', MorePage), at('/inbox', InboxPage), at('/feedback', FeedbackPage), task, at('/settings', ElsewherePage), at('/settings/$', ElsewherePage), at('/background', ElsewherePage), at('/background/$', ElsewherePage)]),
  basepath: BASE.replace(/\/$/, '') || '/', defaultPreload: false,
});

followNotes(router);
