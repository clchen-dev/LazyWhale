// The phone's own page (phone.html): the same LazyWhale, the same data, four buttons. Which browser gets it is decided by
// the server (app/server/src/core/device.ts), and the plugin lazywhale.mobile turns it on.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { router } from './router';
import '../styles.css';
import './phone.css';
import { watchMenus } from '../lib/menus';
import { languageReady } from '../lib/lang';
import { checkBrowser } from '../lib/browser';
import { LetIn } from '../components/LetIn';

watchMenus();
const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false }, mutations: { retry: 0 } } });

void Promise.all([languageReady, checkBrowser()]).then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LetIn><RouterProvider router={router as never} /></LetIn>
    </QueryClientProvider>
  </StrictMode>,
));
