import type { BuiltInTheme } from '../appearance.js';

const css = `:root {
  --font-ui: 'DM Sans', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-display: 'Space Grotesk', system-ui, sans-serif;
  --font-mono: 'JetBrains Mono', ui-monospace, Menlo, monospace;
  --weight-display: 700;
  --weight-strong: 600;
  --weight-heading: 700;
  --weight-body: 500;
  --tracking-display: -0.01em;
  --text-2xs: 0.6875rem;
  --text-xs: 0.75rem;
  --text-sm: 0.8125rem;
  --text-base: 0.875rem;
  --text-md: 0.95rem;
  --text-lg: 1.05rem;
  --text-xl: 1.65rem;
  --text-display: 1.65rem;
  --highlight: oklch(55.29% 0.1129 43.4);
  --highlight-ink: oklch(99% 0 0);
  --bg: #fff;
  --surface: var(--bg);
  --surface-2: oklch(96.6% 0.006 250);
  --surface-3: oklch(94% 0.008 250);
  --fg: oklch(24% 0.022 262);
  --fg-2: oklch(34% 0.02 262);
  --muted: oklch(53% 0.016 258);
  --faint: oklch(66% 0.012 258);
  --border: #e3e3e3;
  --border-strong: #cfcfcf;
  --accent-text: oklch(26% 0.006 260);
  --accent-dim: oklch(22% 0.006 260 / 0.07);
  --primary: var(--highlight);
  --primary-ink: var(--highlight-ink);
  --primary-dim: color-mix(in oklab, var(--highlight) 10%, transparent);
  --focus-ring: var(--primary);
  --selected-ring: var(--primary);
  --selected-text: var(--primary);
  --selected-text-on-tint: color-mix(in oklab, var(--selected-text) 88%, var(--fg));
  --nav-bg: var(--surface);
  --nav-border: var(--border);
  --nav-active-bg: var(--accent-dim);
  --nav-active-fg: var(--selected-text-on-tint);
  --nav-active-marker: var(--selected-ring);
  --ok: oklch(48% 0.12 150);
  --ok-bg: oklch(93% 0.05 150);
  --danger: oklch(52% 0.19 25);
  --danger-bg: oklch(95% 0.04 25);
  --warning: oklch(52% 0.11 75);
  --overlay: oklch(0% 0 0 / 0.45);
  --chat-user-bubble: #1a1b1c;
  --chat-user-bubble-ink: #fff;
  --r-sm: 7px;
  --r-md: 11px;
  --r-lg: 16px;
  --r-pill: 999px;
  --r-control: 7px;
  --shadow-sm: 0 1px 2px rgba(20,28,45,0.05), 0 1px 3px rgba(20,28,45,0.05);
  --shadow-md: 0 4px 14px rgba(20,28,45,0.07), 0 2px 5px rgba(20,28,45,0.05);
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
  --bg: #171717;
  --surface-2: oklch(22% 0 none);
  --surface-3: oklch(26% 0 none);
  --fg: oklch(96% 0.004 250);
  --fg-2: oklch(86% 0.006 250);
  --muted: oklch(70% 0.012 250);
  --faint: oklch(56% 0.012 250);
  --border: oklch(100% 0 0 / 0.11);
  --border-strong: oklch(100% 0 0 / 0.18);
  --accent-text: oklch(97% 0 0);
  --accent-dim: oklch(100% 0 0 / 0.10);
  --primary-dim: color-mix(in oklab, var(--highlight) 16%, transparent);
  --selected-text: color-mix(in oklab, var(--highlight) 78%, white);
  --ok: oklch(74% 0.14 150);
  --ok-bg: oklch(45% 0.08 150 / 0.24);
  --danger: oklch(74% 0.16 25);
  --danger-bg: oklch(50% 0.12 25 / 0.22);
  --warning: oklch(80% 0.12 80);
  --chat-user-bubble: var(--surface-3);
  --chat-user-bubble-ink: var(--fg);
}
`;

const preview = {
  light: { bg: '#ffffff', surface: '#f5f6f8', text: '#1e2330', accent: '#a5583a', border: '#e3e3e3' },,
  dark: { bg: '#171717', surface: '#232323', text: '#f2f3f5', accent: '#a8613f', border: '#333333' },
};

/** DM Sans, white panels and a terracotta accent. The host loads DM Sans, Space Grotesk and JetBrains Mono if it wants them; they are only named. */
export const classicTheme: BuiltInTheme = {
  id: 'classic',
  manifest: { name: 'Classic', description: 'DM Sans, white panels and a terracotta accent.', schemes: ['light', 'dark'], fonts: [], preview },
  css,
};
