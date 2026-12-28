import type { BuiltInTheme } from '../appearance.js';

const css = `:root {
  --font-ui: 'Inter Tight', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-display: 'Inter Tight', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-mono: 'JetBrains Mono', ui-monospace, Menlo, monospace;
  --weight-display: 300;
  --weight-strong: 500;
  --weight-heading: 600;
  --weight-body: 500;
  --tracking-display: -0.04em;
  --text-2xs: 0.6875rem;
  --text-xs: 0.75rem;
  --text-sm: 0.8125rem;
  --text-base: 0.875rem;
  --text-md: 0.95rem;
  --text-lg: 1.1rem;
  --text-xl: 1.65rem;
  --text-display: 3rem;
  --highlight: #c6de4a;
  --highlight-ink: #000000;
  --bg: #e9e9e7;
  --surface: #ffffff;
  --surface-2: #f2f2f1;
  --surface-3: #e3e3e1;
  --fg: #111111;
  --fg-2: #2b2b2b;
  --muted: #646464;
  --faint: #9a9a9a;
  --border: #e0e0de;
  --border-strong: #c9c9c7;
  --accent-text: #111111;
  --accent-dim: rgb(0 0 0 / 0.06);
  --primary: #000000;
  --primary-ink: #ffffff;
  --primary-dim: color-mix(in srgb, var(--highlight) 55%, transparent);
  --focus-ring: #000000;
  --selected-ring: #000000;
  --selected-text: #000000;
  --selected-text-on-tint: #000000;
  --nav-bg: var(--bg);
  --nav-border: transparent;
  --nav-active-bg: var(--highlight);
  --nav-active-fg: var(--highlight-ink);
  --nav-active-marker: transparent;
  --ok: #1d7a3e;
  --ok-bg: #e2f3e6;
  --danger: #c0261b;
  --danger-bg: #fbe7e5;
  --warning: #8a5a00;
  --overlay: rgb(0 0 0 / 0.42);
  --chat-user-bubble: #000000;
  --chat-user-bubble-ink: #ffffff;
  --r-sm: 10px;
  --r-md: 14px;
  --r-lg: 22px;
  --r-pill: 999px;
  --r-control: 999px;
  --shadow-sm: none;
  --shadow-md: 0 12px 32px rgb(0 0 0 / 0.10), 0 2px 6px rgb(0 0 0 / 0.06);
  --space-0-5: 0.125rem;
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 0.75rem;
  --space-4: 1rem;
  --space-5: 1.25rem;
  --space-6: 1.75rem;
  --space-7: 2.25rem;
  --space-8: 2.75rem;
}
:root[data-color-scheme="dark"] {
  --bg: #000000;
  --surface: #121212;
  --surface-2: #1b1b1b;
  --surface-3: #262626;
  --fg: #d7d7d5;
  --fg-2: #bdbdbb;
  --muted: #8d8d8b;
  --faint: #5f5f5d;
  --border: #222222;
  --border-strong: #353535;
  --accent-text: #f1f1ef;
  --accent-dim: rgb(255 255 255 / 0.08);
  --primary: var(--highlight);
  --primary-ink: var(--highlight-ink);
  --primary-dim: color-mix(in srgb, var(--highlight) 16%, transparent);
  --focus-ring: var(--highlight);
  --selected-ring: var(--highlight);
  --selected-text: var(--highlight);
  --selected-text-on-tint: var(--highlight);
  --nav-bg: var(--bg);
  --nav-active-bg: var(--highlight);
  --nav-active-fg: var(--highlight-ink);
  --ok: #8fd19e;
  --ok-bg: rgb(143 209 158 / 0.14);
  --danger: #ff8b7b;
  --danger-bg: rgb(255 139 123 / 0.14);
  --warning: #ebc36b;
  --overlay: rgb(0 0 0 / 0.66);
  --chat-user-bubble: var(--surface-3);
  --chat-user-bubble-ink: var(--accent-text);
  --shadow-md: 0 16px 40px rgb(0 0 0 / 0.6);
}
`;

const preview = {
  light: { bg: '#e9e9e7', surface: '#ffffff', text: '#111111', accent: '#c6de4a', border: '#e0e0de' },,
  dark: { bg: '#000000', surface: '#121212', text: '#d7d7d5', accent: '#c6de4a', border: '#222222' },
};

/** Black canvas, rounded dark cards, large thin type and a lime accent. The host loads Inter Tight and JetBrains Mono if it wants them; they are only named. */
export const glideTheme: BuiltInTheme = {
  id: 'glide',
  manifest: { name: 'Glide', description: 'Black canvas, rounded dark cards, large thin type and a lime accent.', schemes: ['light', 'dark'], fonts: [], preview },
  css,
};
