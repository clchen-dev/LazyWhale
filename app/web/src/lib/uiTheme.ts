// The UI style (Settings → General → UI style; app/server/src/themes.ts, docs/THEMES.md). The server links the chosen
// style's stylesheet into the page before it paints (<link id="lazywhale-ui">); this keeps that link on the chosen style
// when it changes here or in another tab, and lists the styles for Settings and the terminal.
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useSnapshot } from '../queries';

export const useUiThemes = () => useQuery({ queryKey: ['ui-themes'], queryFn: api.uiThemes, staleTime: 60_000 });

/** The style in use, as the server resolved it (a style that cannot be used falls back to LazyWhale's). */
export function useCurrentUiTheme() {
  const q = useUiThemes();
  return q.data?.themes.find((t) => t.id === q.data?.current) ?? null;
}

/** Keeps <link id="lazywhale-ui"> on settings.uiTheme. Mounted once, in the shell. */
export function useUiStyleLink() {
  const want = useSnapshot().data?.settings?.uiTheme;
  const qc = useQueryClient();
  useEffect(() => {
    if (!want) return;
    let link = document.getElementById('lazywhale-ui') as HTMLLinkElement | null;
    if (!link) { link = document.createElement('link'); link.id = 'lazywhale-ui'; link.rel = 'stylesheet'; document.head.appendChild(link); }
    // v is "<style id>-<stamp>"; a style id may have dashes of its own (high-contrast), the stamp has none.
    const v = link.getAttribute('href') ? new URL(link.href, location.href).searchParams.get('v') : null;
    const shown = v && v.includes('-') ? v.slice(0, v.lastIndexOf('-')) : v;
    if (shown === want) return;
    link.href = `api/ui/theme.css?v=${want}-${Date.now().toString(36)}`;
    void qc.invalidateQueries({ queryKey: ['ui-themes'] });
  }, [want, qc]);
}
