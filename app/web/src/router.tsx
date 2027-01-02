// Routes: / (the main chat) · /waiting · /inbox · /feedback · /guide · /background[/$tab] · /task/$id (a task) · /settings[/$section[/$item]]
import { BASE } from './lib/base';
import { createRootRoute, createRoute, createRouter, lazyRouteComponent } from '@tanstack/react-router';
import { Shell, NotFound } from './components/Shell';
import { BackgroundPage, InboxPage, MainPage, WaitingPage } from './routes/Inbox';
import { FeedbackPage } from './routes/Feedback';
import { followNotes } from './lib/noteLinks';
import { taskOfSeg, taskSeg } from './lib/taskPath';
import { fixAddress } from './lib/view';

const rootRoute = createRootRoute({ component: Shell, notFoundComponent: NotFound });
const mainRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: MainPage });
const waitingRoute = createRoute({ getParentRoute: () => rootRoute, path: '/waiting', component: WaitingPage });
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: '/inbox', component: InboxPage });
const feedbackRoute = createRoute({ getParentRoute: () => rootRoute, path: '/feedback', component: FeedbackPage });
// Seen once by most, so it is loaded when asked for.
const guideRoute = createRoute({ getParentRoute: () => rootRoute, path: '/guide', component: lazyRouteComponent(() => import('./routes/Guide'), 'GuidePage') });
const backgroundRoute = createRoute({ getParentRoute: () => rootRoute, path: '/background', component: BackgroundPage });
const backgroundTabRoute = createRoute({ getParentRoute: () => rootRoute, path: '/background/$tab', component: BackgroundPage });
// The task page pulls in xterm; load it on first visit.
const taskRoute = createRoute({ getParentRoute: () => rootRoute, path: '/task/$id', params: { parse: (p) => ({ id: taskOfSeg(p.id) }), stringify: (p) => ({ id: taskSeg(p.id) }) }, component: lazyRouteComponent(() => import('./routes/Task'), 'TaskPage') });

// One page for every setting; the section is in the path so a link can open it there (/settings/terminal).
const settingsComponent = lazyRouteComponent(() => import('./routes/Settings'), 'SettingsPage');
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: settingsComponent });
const settingsItemRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings/$section/$item', component: settingsComponent });
const settingsSectionRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings/$section', component: settingsComponent });

const routeTree = rootRoute.addChildren([mainRoute, waitingRoute, inboxRoute, feedbackRoute, guideRoute, backgroundRoute, backgroundTabRoute, taskRoute, settingsRoute, settingsSectionRoute, settingsItemRoute]);

fixAddress();

export const router = createRouter({ routeTree, basepath: BASE.replace(/\/$/, '') || '/', defaultPreload: false });

followNotes(router);

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
