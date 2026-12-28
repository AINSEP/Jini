import type { BuiltInTheme } from './appearance.js';

const css = `:root {
  --font-ui: 'DM Sans', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-display: 'DM Sans', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-mono: 'Geist Mono', ui-monospace, Menlo, monospace;
  --weight-display: 600; --weight-strong: 600; --weight-heading: 600; --weight-body: 500; --tracking-display: -0.015em;
  --text-2xs: .6875rem; --text-xs: .75rem; --text-sm: .8125rem; --text-base: .875rem; --text-md: .95rem;
  --text-lg: 1.1rem; --text-xl: 1.4rem; --text-display: 1.9rem;
  --highlight: #e8741a; --highlight-ink: #ffffff;
  --canvas-from: #eaded0; --canvas-to: #b7c3cd; --canvas-glow: color-mix(in srgb, var(--highlight) 34%, #fff3e0);
  --bg: #ece5dc; --surface: rgb(255 255 255 / .42); --surface-2: rgb(74 52 34 / .07); --surface-3: rgb(74 52 34 / .12);
  --fg: #1f1712; --fg-2: #33281f; --muted: #3d3128; --faint: #45392f;
  --border: rgb(74 52 34 / .12); --border-strong: rgb(74 52 34 / .38);
  --accent-text: #1f1712; --accent-dim: rgb(74 52 34 / .09);
  --primary: var(--highlight); --primary-ink: var(--highlight-ink);
  --primary-dim: color-mix(in srgb, var(--highlight) 24%, transparent);
  --focus-ring: #1f1712; --selected-ring: var(--highlight); --selected-text: #1f1712; --selected-text-on-tint: #1f1712;
  --nav-bg: rgb(255 255 255 / .22); --nav-border: transparent; --nav-active-bg: rgb(255 255 255 / .6);
  --nav-active-fg: #1f1712; --nav-active-marker: transparent;
  --ok: #0a3a18; --ok-bg: rgb(22 82 39 / .12); --danger: #6e0c06; --danger-bg: rgb(143 21 12 / .1); --warning: #523300;
  --overlay: rgb(40 28 18 / .36);
  --chat-user-bubble: color-mix(in srgb, var(--highlight) 24%, transparent); --chat-user-bubble-ink: #1f1712;
  --r-sm: 8px; --r-md: 10px; --r-lg: 12px; --r-pill: 999px; --r-control: 999px;
  --shadow-sm: none; --shadow-md: 0 24px 60px rgb(40 28 18 / .28), 0 3px 10px rgb(40 28 18 / .12);
  --shell-tint: #f5efe8; --shell-opacity: 74%; --shell-blur: 26px; --shell-saturate: 1.25; --shell-brightness: 1.08;
  --shell-gap: 28px; --shell-inset-block: 28px; --shell-inset-inline: max(80px, 5.6vw); --shell-radius: 18px;
  --shell-border: rgb(255 255 255 / .9); --shell-shadow: 0 14px 44px rgb(40 28 18 / .16);
  --float-tint: #f7f2ec; --float-opacity: 92%; --card-sheen: rgb(255 255 255 / .35); --nav-pill-ink: #ffffff;
  --space-0-5: .125rem; --space-1: .25rem; --space-2: .5rem; --space-3: .75rem; --space-4: 1rem;
  --space-5: 1.25rem; --space-6: 1.75rem; --space-7: 2.25rem; --space-8: 2.75rem;
}
:root[data-color-scheme="dark"] {
  --highlight: #e8741a; --highlight-ink: #ffffff;
  --canvas-from: #3d2e27; --canvas-to: #17151b; --canvas-glow: color-mix(in srgb, var(--highlight) 46%, #2b2523);
  --bg: #2b2523; --surface: rgb(255 255 255 / .06); --surface-2: rgb(255 255 255 / .04); --surface-3: rgb(255 255 255 / .09);
  --fg: #ffffff; --fg-2: #f8f4f1; --muted: #f0eae5; --faint: #efe9e4;
  --border: rgb(255 255 255 / .09); --border-strong: rgb(255 255 255 / .42);
  --accent-text: #ffffff; --accent-dim: rgb(255 255 255 / .1);
  --primary-dim: color-mix(in srgb, var(--highlight) 34%, transparent);
  --focus-ring: #ffffff; --selected-text: #ffffff; --selected-text-on-tint: #ffffff;
  --nav-bg: rgb(255 255 255 / .07); --nav-active-bg: rgb(255 255 255 / .13); --nav-active-fg: #ffffff;
  /* --muted stays near white on the glass, so the composer is a darker well where a dimmer placeholder reads. */
  --composer-fill: rgb(0 0 0 / .38); --placeholder: #ada59f;
  --ok: #d3f5ce; --ok-bg: rgb(195 240 189 / .14); --danger: #ffdfd9; --danger-bg: rgb(255 208 199 / .14); --warning: #ffe9b8;
  --overlay: rgb(12 8 6 / .5);
  --chat-user-bubble: color-mix(in srgb, var(--highlight) 34%, transparent); --chat-user-bubble-ink: #ffffff;
  --shell-tint: #3a3330; --shell-opacity: 70%; --shell-saturate: 1.45; --shell-brightness: .6;
  --shell-shadow: 0 14px 44px rgb(0 0 0 / .28); --shell-border: rgb(255 255 255 / .6);
  --float-tint: #3b3431; --card-sheen: rgb(255 255 255 / .04);
  --shadow-md: 0 28px 70px rgb(0 0 0 / .5), 0 3px 12px rgb(0 0 0 / .3);
}
`;

const preview = {
  light: { bg: '#c9b8a4', surface: '#f3ede5', text: '#1f1712', accent: '#e8741a', border: '#ffffff' },
  dark: { bg: '#1d1613', surface: '#4a403b', text: '#ffffff', accent: '#e8741a', border: '#a89f99' },
};

/** Share the picture-free theme with the downloadable template. */
export function createGlassBaseTheme(): BuiltInTheme {
  return {
    id: 'glass',
    manifest: {
      name: 'Glass', description: 'Smoky frosted panels: lamplight at night, daylight by day.',
      schemes: ['light', 'dark'], fonts: [], preview, layout: { navigation: 'pill', topbar: 'separate' },
    },
    css,
  };
}
