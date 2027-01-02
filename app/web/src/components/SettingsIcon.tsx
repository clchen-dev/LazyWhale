// The colored square with a white sign in front of each line of the settings' list, and beside a page's name. The color
// says what kind it is: blue the page itself, grey the machine and this version, teal what works for you in the
// background, indigo the agents, purple how you and LazyWhale talk. A plugin of its own gets the plug, in grey.
const ICONS: Record<string, [tone: string, path: string]> = {
  general: ['blue', 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4'],
  notifications: ['blue', 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4'],
  shortcuts: ['grey', 'M3.5 6.5h17v11h-17zM7 10h.2M10.300 10h.2M13.600 10h.2M16.900 10h.2M8 14h8'],
  connectors: ['blue', 'M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1'],
  terminal: ['blue', 'M3.5 5h17v14h-17zM7 9.5l3 2.5-3 2.5M12.5 15H17'],
  mobile: ['teal', 'M8 3.500h8v17H8zM11 17.500h2'],
  updates: ['grey', 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14'],
  machine: ['grey', 'M4 5h16v11H4zM9 20h6M12 16v4'],
  diagnostics: ['grey', 'M3.500 12h4l2.500-6 4 12 2.500-6h4'],
  browsers: ['grey', 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM4 12h16M12 4c2.4 2.2 3.5 5 3.5 8s-1.1 5.8-3.5 8c-2.4-2.2-3.5-5-3.5-8s1.1-5.8 3.5-8z'],
  about: ['grey', 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 11v5M12 8v.2'],
  plugins: ['grey', 'M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z'],
  messages: ['teal', 'M4 13l2.5-8h11L20 13v6H4zM4 13h4.5l1.5 2.5h4l1.5-2.5H20'],
  cron: ['teal', 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4.5l3 2'],
  codex: ['indigo', 'M8.5 8L4.5 12l4 4M15.5 8l4 4-4 4'],
  opencode: ['indigo', 'M6 4h12v16H6zM9.500 8h5v8h-5z'],
  'opencode-go': ['indigo', 'M6 4h12v16H6zM9.500 8h5v8h-5z'],
  grok: ['indigo', 'M5 19L19 5M12 5a7 7 0 0 0-5.500 11.300M12 19a7 7 0 0 0 5.500-11.300'],
  history: ['purple', 'M4 5h16v11H11l-4.500 3.500V16H4zM12 8v3l2 1.200'],
  voice: ['purple', 'M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4zM6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3'],
  tailscale: ['teal', 'M7.500 3.500h9v17h-9zM11 17.500h2'],
  feedback: ['purple', 'M4 10v4h3.500L17 18.500v-13L7.500 10zM8 15l1.500 5M20.500 10v4'],
  guide: ['purple', 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM15.200 8.800l-1.900 4.500-4.500 1.900 1.900-4.500z'],
  pets: ['purple', 'M12 12c-3 0-5.5 2.6-5.5 5 0 1.7 1.2 2.5 2.7 2.5 1.1 0 1.8-.5 2.8-.5s1.7.5 2.8.5c1.5 0 2.7-.8 2.7-2.5 0-2.4-2.5-5-5.5-5zM4.5 10v1.500M9 4.500v2.500M15 4.500v2.500M19.5 10v1.5'],
  models: ['indigo', 'M12 3.500l1.900 5.100 5.100 1.900-5.100 1.900L12 17.500l-1.900-5.100L5 10.500l5.100-1.900zM18.500 16v4M16.500 18h4'],
  claude: ['indigo', 'M12 4.500v15M5.500 8.200l13 7.600M18.500 8.200l-13 7.600'],
  accounts: ['blue', 'M12 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM5 20a7 7 0 0 1 14 0'],
  autopilot: ['blue', 'M3.5 11.500L20.500 4l-5 16.500-4-7z'],
  auto: ['blue', 'M13 3.500L6 13.500h5l-1 7 7-10h-5z'],
};
const PLUG: [string, string] = ['grey', 'M9 4v5M15 4v5M6.5 9h11v3a5.5 5.5 0 0 1-11 0zM12 17.5V21'];

export function SettingsIcon({ id, big = false }: { id: string; big?: boolean }) {
  const [tone, path] = ICONS[id] ?? PLUG;
  return (
    <span className={`set-ico ${tone} ${big ? 'big' : ''}`} aria-hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
    </span>
  );
}
