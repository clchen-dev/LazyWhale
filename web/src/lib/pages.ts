// The address of each of LazyWhale's own pages, by the name it had as a tab ("now", "signals", …): a desktop
// notification and an old link (/?tab=now) still say it that way.
const PAGES: Record<string, string> = { chat: '/', now: '/waiting', signals: '/inbox', cron: '/background/cron', memory: '/background/memory', status: '/background/status' };
export const pageOf = (tab: string | null | undefined): string | null => (tab && Object.hasOwn(PAGES, tab) ? PAGES[tab]! : null);
