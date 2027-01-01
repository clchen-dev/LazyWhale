// Routes: / (the main chat) · /waiting · /inbox · /connections · /background[/$tab] · /task/$id (a task) · /settings[/$section[/$item]]
import { BASE, stripBase, withBase } from './lib/base';
import { createRootRoute, createRoute, createRouter, lazyRouteComponent } from '@tanstack/react-router';
import { Shell, NotFound } from './components/Shell';
import { ConnectionsPage } from './routes/Connections';
import { BackgroundPage, InboxPage, MainPage, WaitingPage } from './routes/Inbox';
import { onNoteClick } from './lib/notify';
import { pageOf } from './lib/pages';
import { taskOfSeg, taskSeg, todaysPath } from './lib/taskPath';

const rootRoute = createRootRoute({ component: Shell, notFoundComponent: NotFound });
const mainRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: MainPage });
const waitingRoute = createRoute({ getParentRoute: () => rootRoute, path: '/waiting', component: WaitingPage });
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: '/inbox', component: InboxPage });
const connectionsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/connections', component: ConnectionsPage });
const backgroundRoute = createRoute({ getParentRoute: () => rootRoute, path: '/background', component: BackgroundPage });
const backgroundTabRoute = createRoute({ getParentRoute: () => rootRoute, path: '/background/$tab', component: BackgroundPage });
// The task page pulls in xterm; load it on first visit.
const taskRoute = createRoute({ getParentRoute: () => rootRoute, path: '/task/$id', params: { parse: (p) => ({ id: taskOfSeg(p.id) }), stringify: (p) => ({ id: taskSeg(p.id) }) }, component: lazyRouteComponent(() => import('./routes/Task'), 'TaskPage') });

// One page for every setting; the section is in the path so a link can open it there (/settings/terminal).
const settingsComponent = lazyRouteComponent(() => import('./routes/Settings'), 'SettingsPage');
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: settingsComponent });
const settingsItemRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings/$section/$item', component: settingsComponent });
const settingsSectionRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings/$section', component: settingsComponent });

const routeTree = rootRoute.addChildren([mainRoute, waitingRoute, inboxRoute, connectionsRoute, backgroundRoute, backgroundTabRoute, taskRoute, settingsRoute, settingsSectionRoute, settingsItemRoute]);

// An old address (/t/5, /t/M-5, /machine) becomes the one of today.
{
  const l = window.location, short = withBase(todaysPath(stripBase(l.pathname)));
  if (short !== l.pathname) window.history.replaceState(window.history.state, '', short + l.search + l.hash);
}

// An old link to a tab of the one page there was (/?tab=now) becomes the address of that page.
{
  const to = pageOf(new URLSearchParams(window.location.search).get('tab'));
  if (to && stripBase(window.location.pathname) === '/') window.history.replaceState(window.history.state, '', withBase(to));
}

export const router = createRouter({ routeTree, basepath: BASE.replace(/\/$/, '') || '/', defaultPreload: false });

// Where a click on a desktop notification goes (lib/notify.ts).
onNoteClick((l) => {
  if (l.page === 'task') void router.navigate({ to: '/task/$id', params: { id: l.id } });
  else if (l.page === 'settings') void router.navigate({ to: '/settings/$section', params: { section: l.section } });
  else if (l.page === 'machine') void router.navigate({ to: '/settings/$section', params: { section: 'machine' } });
  else router.history.push(withBase(pageOf(l.tab) ?? '/'));
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
