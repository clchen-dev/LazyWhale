// Where the page lives (user, 2026-10-21): at "/" directly, or under a path prefix behind a reverse proxy that strips
// the prefix and sends X-Forwarded-Prefix. The server puts it into index.html as <base href> and window.__BASE__;
// every URL the page builds (api calls, websockets, the router, app links) starts from it. Always ends with "/".
declare global {
  interface Window { __BASE__?: string }
}

export const BASE: string = (typeof window !== 'undefined' && window.__BASE__) || '/';

/** An app path ("api/site", "/task/KEY") under the base: "/lazywhale/api/site", "/lazywhale/task/KEY". */
export const withBase = (path: string) => BASE + path.replace(/^\/+/, '');

/** A location pathname without the base: "/lazywhale/task/KEY" → "/task/KEY". */
export const stripBase = (pathname: string) => (BASE !== '/' && pathname.startsWith(BASE) ? '/' + pathname.slice(BASE.length) : pathname);

/** The websocket origin and base: "wss://host:port/lazywhale/". */
export const wsBase = () => `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${BASE}`;
