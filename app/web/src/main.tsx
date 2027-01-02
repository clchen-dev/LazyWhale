import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { router } from './router';
import './styles.css';
import { setTheme } from './lib/theme';
import { watchMenus } from './lib/menus';
import { languageReady } from './lib/lang';
import { checkBrowser } from './lib/browser';
import { LetIn } from './components/LetIn';

// The page's one address is localhost: opened at 127.0.0.1 it goes there, same page. What a browser keeps (light or dark)
// is kept per address, so that choice goes along.
{
  const l = window.location, look = new URLSearchParams(l.hash.slice(1)).get('look');
  if (l.hostname === '127.0.0.1') {
    let t: string | null = null;
    try { t = localStorage.getItem('lazywhale.theme'); } catch { /* private window */ }
    l.replace(`${l.protocol}//localhost${l.port && `:${l.port}`}${l.pathname}${l.search}${t === 'light' || t === 'dark' ? `#look=${t}` : l.hash}`);
  } else if (look === 'light' || look === 'dark') {
    if (!localStorage.getItem('lazywhale.theme')) setTheme(look);
    window.history.replaceState(window.history.state, '', l.pathname + l.search);
  }
}

watchMenus();
const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false }, mutations: { retry: 0 } } });

// The desktop pet's window has its own entry (pet.html, src/pet.tsx).
void Promise.all([languageReady, checkBrowser()]).then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LetIn><RouterProvider router={router} /></LetIn>
    </QueryClientProvider>
  </StrictMode>,
));
