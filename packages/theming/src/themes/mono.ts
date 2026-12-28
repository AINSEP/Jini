import type { BuiltInTheme } from '../appearance.js';

const css = `:root {
  --font-ui: 'Geist', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-display: 'Geist', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-mono: 'Geist Mono', ui-monospace, Menlo, monospace;
  --weight-display: 600;
  --weight-strong: 600;
  --weight-heading: 700;
  --weight-body: 500;
  --tracking-display: -0.035em;
  --text-2xs: 0.6875rem;
  --text-xs: 0.75rem;
  --text-sm: 0.8125rem;
  --text-base: 0.875rem;
  --text-md: 0.95rem;
  --text-lg: 1.05rem;
  --text-xl: 1.6rem;
  --text-display: 2.1rem;
  --highlight: var(--fg);
  --highlight-ink: var(--bg);
  --bg: #ffffff;
  --surface: #ffffff;
  --surface-2: #f3f3f3;
  --surface-3: #e6e6e6;
  --fg: #000000;
  --fg-2: #1f1f1f;
  --muted: #5c5c5c;
  --faint: #8f8f8f;
  --border: #dcdcdc;
  --border-strong: #000000;
  --accent-text: #000000;
  --accent-dim: rgb(0 0 0 / 0.06);
  --primary: #000000;
  --primary-ink: #ffffff;
  --primary-dim: rgb(0 0 0 / 0.08);
  --focus-ring: #000000;
  --selected-ring: #000000;
  --selected-text: #000000;
  --selected-text-on-tint: #000000;
  --nav-bg: var(--surface);
  --nav-border: var(--border);
  --nav-active-bg: var(--highlight);
  --nav-active-fg: var(--highlight-ink);
  --nav-active-marker: transparent;
  --ok: #000000;
  --ok-bg: #f3f3f3;
  --danger: #000000;
  --danger-bg: #f3f3f3;
  --warning: #000000;
  --overlay: rgb(0 0 0 / 0.5);
  --chat-user-bubble: #000000;
  --chat-user-bubble-ink: #ffffff;
  --r-sm: 4px;
  --r-md: 6px;
  --r-lg: 8px;
  --r-pill: 999px;
  --r-control: 4px;
  --shadow-sm: none;
  --shadow-md: 0 0 0 1px #000000;
  --space-0-5: 0.125rem;
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 0.75rem;
  --space-4: 1rem;
  --space-5: 1.25rem;
  --space-6: 1.5rem;
  --space-7: 2rem;
  --space-8: 2.5rem;
}
:root[data-color-scheme="dark"] {
  --bg: #000000;
  --surface: #000000;
  --surface-2: #141414;
  --surface-3: #262626;
  --fg: #ffffff;
  --fg-2: #e6e6e6;
  --muted: #a3a3a3;
  --faint: #6b6b6b;
  --border: #2e2e2e;
  --border-strong: #ffffff;
  --accent-text: #ffffff;
  --accent-dim: rgb(255 255 255 / 0.10);
  --primary: #ffffff;
  --primary-ink: #000000;
  --primary-dim: rgb(255 255 255 / 0.12);
  --focus-ring: #ffffff;
  --selected-ring: #ffffff;
  --selected-text: #ffffff;
  --selected-text-on-tint: #ffffff;
  --ok: #ffffff;
  --ok-bg: #141414;
  --danger: #ffffff;
  --danger-bg: #141414;
  --warning: #ffffff;
  --overlay: rgb(0 0 0 / 0.7);
  --chat-user-bubble: #ffffff;
  --chat-user-bubble-ink: #000000;
  --shadow-md: 0 0 0 1px #ffffff;
}
`;

const preview = {
  light: { bg: '#ffffff', surface: '#ffffff', text: '#000000', accent: '#000000', border: '#dcdcdc' },,
  dark: { bg: '#000000', surface: '#000000', text: '#ffffff', accent: '#ffffff', border: '#2e2e2e' },
};

/** Pure black and white with hard lines and no accent color. The host loads Geist and Geist Mono if it wants them; they are only named. */
export const monoTheme: BuiltInTheme = {
  id: 'mono',
  manifest: { name: 'Mono', description: 'Pure black and white with hard lines and no accent color.', schemes: ['light', 'dark'], fonts: [], preview },
  css,
};
