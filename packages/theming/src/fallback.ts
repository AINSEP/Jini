import { splitThemeCss, validateThemeCss, type ThemeCssOptions } from './css.js';

type Palette = {
  bg: string; surface: string; text: string; muted: string; border: string;
  primary: string; primaryInk: string; success: string; danger: string; warning: string;
};
export type FallbackTheme = {
  light: Palette; dark: Palette; fonts: { body: string; heading: string; mono?: string }; radius?: string;
};

/* Every design-system token, valued from Jini's own default theme, so a token a theme leaves out lands on
   Jini's value instead of going blank. Colours, fonts and radius come straight from
   defaultAdminTheme; type and spacing read Jini's --jini-font-size-* and --jini-space-*, which no
   theme maps, so nothing cycles through bridge.css. Derived roles are mixes of Jini's colours.

   Why not a cascade layer: Jini's ui/styles/admin.css declares --surface, --bg, … on :root from
   --jini-*, and bridge.css feeds those back from the design-system tokens. If a theme leaves a token out,
   that loop would win over any layer and resolve to nothing. So this sheet is unlayered, after
   Jini's CSS and before the theme sheets, and every selector here weighs exactly one class:
   it beats Jini's :root, and loses to any later theme.css :root block, in light and dark.
   :where(:root) keeps the dark selector at that weight. */
const palette = (c: Palette) => `
  --bg: ${c.bg}; --surface: ${c.surface}; --surface-2: ${c.surface}; --surface-3: ${c.surface};
  --fg: ${c.text}; --fg-2: ${c.text}; --muted: ${c.muted}; --faint: ${c.muted};
  --border: ${c.border}; --border-strong: ${c.border};
  --primary: ${c.primary}; --primary-ink: ${c.primaryInk}; --primary-dim: color-mix(in srgb, ${c.primary} 12%, ${c.surface});
  --highlight: ${c.primary}; --highlight-ink: ${c.primaryInk};
  --accent-text: ${c.text}; --accent-dim: color-mix(in srgb, ${c.primary} 10%, ${c.surface});
  --focus-ring: ${c.primary}; --selected-ring: ${c.primary}; --selected-text: ${c.text}; --selected-text-on-tint: ${c.text};
  --nav-bg: ${c.surface}; --nav-border: ${c.border};
  --nav-active-bg: color-mix(in srgb, ${c.primary} 10%, ${c.surface}); --nav-active-fg: ${c.text}; --nav-active-marker: ${c.primary};
  --ok: ${c.success}; --ok-bg: color-mix(in srgb, ${c.success} 12%, ${c.bg});
  --danger: ${c.danger}; --danger-bg: color-mix(in srgb, ${c.danger} 12%, ${c.bg}); --warning: ${c.warning};
  --chat-user-bubble: ${c.surface}; --chat-user-bubble-ink: ${c.text};`;

export function createJiniFallbackCss(theme: FallbackTheme): string {
  return fallbackCss(theme, '');
}

function fallbackCss({ fonts, radius = '8px', light, dark }: FallbackTheme, scope: string): string {
  return `:root${scope} {
  --font-ui: ${fonts.body}; --font-display: ${fonts.heading}; --font-mono: ${fonts.mono ?? 'ui-monospace, monospace'};
  --weight-display: var(--jini-font-weight-semibold); --weight-strong: var(--jini-font-weight-semibold);
  --weight-heading: var(--jini-font-weight-bold); --weight-body: var(--jini-font-weight-medium); --tracking-display: normal;
  --text-2xs: var(--jini-font-size-2xs); --text-xs: var(--jini-font-size-xs); --text-sm: var(--jini-font-size-sm);
  --text-base: var(--jini-font-size-base); --text-md: var(--jini-font-size-md); --text-lg: var(--jini-font-size-lg);
  --text-xl: var(--jini-font-size-xl); --text-display: var(--jini-font-size-xl);
  --space-0-5: calc(var(--jini-space-1) / 2); --space-1: var(--jini-space-1); --space-2: var(--jini-space-2);
  --space-3: var(--jini-space-3); --space-4: var(--jini-space-4); --space-5: var(--jini-space-5);
  --space-6: var(--jini-space-6); --space-7: var(--jini-space-7); --space-8: var(--jini-space-8);
  --r-sm: ${radius}; --r-md: ${radius}; --r-lg: calc(${radius} * 1.5); --r-pill: 999px; --r-control: ${radius};
  --shadow-sm: none; --shadow-md: 0 8px 24px rgb(0 0 0 / 0.16); --overlay: rgb(0 0 0 / 0.45);${palette(light)}
}
:where(:root)${scope}[data-color-scheme="dark"] {${palette(dark)}
}
`;
}

const bridgeRules = `/* The one mapping from design-system tokens to Jini's theme inputs.
   Jini declares its defaults on :root; the doubled :root:root here outranks them whatever order
   the stylesheets load in, including Jini CSS a lazy route adds later.
   Design-system tokens already change with data-color-scheme, so both Jini schemes read the same names.
   A theme never edits this file: it sets the Design-system tokens and every Jini component follows. */
:root:root {
  /* Jini palette inputs (ui/styles/variables.css derives --jini-bg, --jini-text, … from these). */
  --jini-theme-light-bg: var(--bg);
  --jini-theme-light-surface: var(--surface);
  --jini-theme-light-text: var(--fg);
  --jini-theme-light-muted: var(--muted);
  --jini-theme-light-border: var(--border);
  --jini-theme-light-primary: var(--primary);
  --jini-theme-light-primary-ink: var(--primary-ink);
  --jini-theme-light-danger: var(--danger);
  --jini-theme-light-success: var(--ok);
  --jini-theme-light-warning: var(--warning);
  --jini-theme-dark-bg: var(--bg);
  --jini-theme-dark-surface: var(--surface);
  --jini-theme-dark-text: var(--fg);
  --jini-theme-dark-muted: var(--muted);
  --jini-theme-dark-border: var(--border);
  --jini-theme-dark-primary: var(--primary);
  --jini-theme-dark-primary-ink: var(--primary-ink);
  --jini-theme-dark-danger: var(--danger);
  --jini-theme-dark-success: var(--ok);
  --jini-theme-dark-warning: var(--warning);
  --jini-theme-accent-text: var(--accent-text);

  --jini-ui-sortable-accent: var(--primary);
  --jini-ui-sortable-surface: var(--surface);
  --jini-ui-sortable-text: var(--fg);
  --jini-ui-sortable-muted: var(--muted);

  /* Jini type and shape inputs. Jini derives its radius scale from --jini-radius. */
  --jini-font-body: var(--font-ui);
  --jini-font-heading: var(--font-display);
  --jini-font-mono: var(--font-mono);
  --jini-radius: var(--r-sm);

  /* Jini material roles (ADR-069): canvas, cards, rail, controls, overlays. */
  --jini-theme-app-bg: var(--bg);
  --jini-theme-shell-bg: var(--bg);
  --jini-theme-panel-bg: var(--surface);
  --jini-theme-panel-border: var(--border);
  --jini-theme-panel-shadow: var(--shadow-sm);
  --jini-theme-rail-bg: var(--nav-bg);
  --jini-theme-rail-border: var(--nav-border);
  --jini-theme-control-bg: var(--surface);
  --jini-theme-control-border: var(--border-strong);
  --jini-theme-control-thumb-bg: var(--surface);
  --jini-theme-control-solid-ink: var(--primary-ink);
  --jini-theme-overlay-bg: var(--overlay);
  --jini-theme-overlay-shadow: var(--shadow-md);
  --jini-theme-overlay-menu-shadow: var(--shadow-md);
  --jini-theme-overlay-toast-shadow: var(--shadow-md);
  --jini-theme-overlay-tooltip-bg: var(--fg);
  --jini-theme-overlay-tooltip-text: var(--bg);
  --jini-theme-overlay-tooltip-border: transparent;
  --jini-theme-border-width: 1px;

  /* Jini chat inputs, read by the assistant dock (styles/assistant.css). */
  --jini-theme-chat-bg: var(--bg);
  --jini-theme-chat-panel: var(--surface);
  --jini-theme-chat-subtle: var(--surface-2);
  --jini-theme-chat-text: var(--fg);
  --jini-theme-chat-text-strong: var(--accent-text);
  --jini-theme-chat-muted: var(--muted);
  --jini-theme-chat-faint: var(--faint);
  --jini-theme-chat-border: var(--border);
  --jini-theme-chat-border-strong: var(--border-strong);
  --jini-theme-chat-border-soft: var(--border);
  --jini-theme-chat-accent: var(--accent-text);
  --jini-theme-chat-accent-soft: var(--surface-2);
  --jini-theme-chat-danger: var(--danger);
  --jini-theme-chat-radius: var(--r-sm);
  --jini-theme-chat-radius-lg: var(--r-md);
  --jini-theme-chat-user-bubble: var(--chat-user-bubble);
  --jini-theme-chat-user-bubble-ink: var(--chat-user-bubble-ink);

  /* The appearance settings of this package (react/appearance.css). */
  --jini-theming-weight-strong: var(--weight-strong);
}

/* Native controls, scrollbars and form fields follow the resolved scheme. */
:root { color-scheme: light; }
:root[data-color-scheme="dark"] { color-scheme: dark; }`;

/** Supply concrete fallbacks with the bridge so the admin aliases cannot feed back into it. */
export function themeBridgeCss(theme: FallbackTheme): string {
  return createJiniFallbackCss(theme) + bridgeRules;
}

/** The active theme's rules also use this scope to outrank admin CSS loaded by lazy routes. */
export const appearanceScope = '[data-jini-theme]';

export function appearanceBridgeCss(theme: FallbackTheme): string {
  return fallbackCss(theme, appearanceScope) + bridgeRules;
}

/** Place this sheet after Jini's admin CSS. Font imports must precede the fallback and bridge. */
export function createThemeSheet({ css, theme }: { css: string; theme: FallbackTheme }, options: ThemeCssOptions = {}): string {
  const checked = validateThemeCss(css, options);
  if (!checked.ok) throw new TypeError(checked.error);
  const { imports, rules } = splitThemeCss(css, options);
  return [...imports, themeBridgeCss(theme), rules].join('\n');
}
