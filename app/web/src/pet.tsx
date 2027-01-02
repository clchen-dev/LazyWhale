import { Component, StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLiveEvents } from './api';
import { PetDesktop } from './components/Pet';
import { setClientKind } from './lib/notify';
import { languageReady } from './lib/lang';
import { checkBrowser } from './lib/browser';
import './styles.css';

/*
 * The desktop pet's window (app/desktop/main.cjs loads /pet, served from pet.html): only LazyWhale itself, no board, no
 * router, so the always-open window loads and keeps less than the full page.
 */
setClientKind('pet');
const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false }, mutations: { retry: 0 } } });
/**
 * An error while drawing would take the whole page down and leave the window blank: load the page again after 5 s
 * instead. (The window's watchdog would also reload it, after a minute without a heartbeat.)
 */
class ReloadOnError extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.error('pet page failed; reloading in 5 s', e); setTimeout(() => window.location.reload(), 5000); }
  render() { return this.state.failed ? null : this.props.children; }
}
function PetWindow() { useLiveEvents(); useEffect(() => { document.title = 'LazyWhale'; }, []); return <PetDesktop />; }

void Promise.all([languageReady, checkBrowser()]).then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}><ReloadOnError><PetWindow /></ReloadOnError></QueryClientProvider>
  </StrictMode>,
));
