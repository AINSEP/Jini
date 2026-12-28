import type { ThemeCssOptions } from './css.js';
import type { ThemeBackdrop, ThemeLayout } from './images.js';
import { readThemeTokens } from './package.js';

/** What a host puts on the root element for the active theme. A null attribute is removed. */
export type ThemeLook = {
  attributes: Record<'data-shell' | 'data-backdrop' | 'data-nav' | 'data-topbar', string | null>
    /** Present only with pre-blurred pictures. */
    & { 'data-preblurred-wallpaper'?: string };
  /** Hands the theme's tokens and pictures to shell.css; empty when the theme asks for no frame. */
  css: string;
};

export type ThemeLookInput = {
  /** The active theme's sheets, base first. */
  sheets: readonly string[];
  layout?: ThemeLayout | undefined;
  /** Addresses the page can load (a bundled asset URL or a data: URL), not package paths. */
  backdrop?: ThemeBackdrop | undefined;
  /**
   * Copies of the backdrop with the theme's panel blur, saturation and brightness already applied.
   * With them, wide windows paint these behind the panels instead of blurring while scrolling.
   * Ignored without a backdrop.
   */
  preblurred?: ThemeBackdrop | undefined;
};

const frameToken = /^--(?:shell-|panel-(?:tint|opacity)$|float-|card-sheen$|canvas-(?:from|to|glow)$)/;
const styleId = 'jini-theme-look';

const composerToken = /^--(?:composer-fill|placeholder)$/;

function setsToken(sheets: readonly string[], token: RegExp, options: ThemeCssOptions): boolean {
  return sheets.some(sheet => Object.values(readThemeTokens(sheet, options))
    .some(block => [...block.keys()].some(name => token.test(name))));
}

/** Only for a theme that asks: these rules also outrank the composer's focus and drop colours. */
const composerCss = `:root .admin-chat-dock .jini-chat-pane .jini-composer { background: var(--composer-fill, var(--jini-chat-subtle)); }
:root .admin-chat-dock .jini-chat-pane .jini-composer-input::placeholder { color: var(--placeholder, var(--jini-chat-muted)); opacity: 1; }
`;

/** A quoted CSS string; line breaks cannot appear inside one, so they are dropped. */
const cssUrl = (url: string): string => `url("${url.replace(/[\r\n\f]/g, '').replace(/["\\]/g, '\\$&')}")`;

function pictureRules(property: string, pictures: ThemeBackdrop | undefined): string {
  if (!pictures) return '';
  return `:root { ${property}: ${cssUrl(pictures.light)}; }\n`
    + `:root[data-color-scheme="dark"] { ${property}: ${cssUrl(pictures.dark)}; }\n`;
}

/**
 * shell.css reads only --jini-theming-* names, so themes keep writing the plain token names. A token
 * the theme leaves out stays unset here too, and shell.css falls back as if it had read the plain one.
 */
const shellTokensCss = `:root {
  --jini-theming-bg: var(--bg);
  --jini-theming-surface: var(--surface);
  --jini-theming-border-strong: var(--border-strong);
  --jini-theming-highlight: var(--highlight);
  --jini-theming-highlight-ink: var(--highlight-ink);
  --jini-theming-nav-bg: var(--nav-bg);
  --jini-theming-nav-pill-ink: var(--nav-pill-ink);
  --jini-theming-canvas-image: var(--canvas-image);
  --jini-theming-canvas-from: var(--canvas-from);
  --jini-theming-canvas-to: var(--canvas-to);
  --jini-theming-canvas-glow: var(--canvas-glow);
  --jini-theming-shell-tint: var(--shell-tint);
  --jini-theming-shell-opacity: var(--shell-opacity);
  --jini-theming-shell-blur: var(--shell-blur);
  --jini-theming-shell-saturate: var(--shell-saturate);
  --jini-theming-shell-brightness: var(--shell-brightness);
  --jini-theming-shell-gap: var(--shell-gap);
  --jini-theming-shell-inset-block: var(--shell-inset-block);
  --jini-theming-shell-inset-inline: var(--shell-inset-inline);
  --jini-theming-shell-radius: var(--shell-radius);
  --jini-theming-shell-border: var(--shell-border);
  --jini-theming-shell-shadow: var(--shell-shadow);
  --jini-theming-panel-tint: var(--panel-tint);
  --jini-theming-panel-opacity: var(--panel-opacity);
  --jini-theming-float-blur: var(--float-blur);
  --jini-theming-float-shadow: var(--float-shadow);
  --jini-theming-float-tint: var(--float-tint);
  --jini-theming-float-opacity: var(--float-opacity);
  --jini-theming-card-sheen: var(--card-sheen);
  --jini-theming-preblurred-wallpaper-image: var(--preblurred-wallpaper-image);
}
`;

function lookAttributes(framed: boolean, { backdrop, preblurred }: Pick<ThemeLookInput, 'backdrop' | 'preblurred'>,
  layout: ThemeLayout): ThemeLook['attributes'] {
  return {
    'data-shell': framed ? '' : null,
    'data-backdrop': backdrop ? '' : null,
    'data-nav': layout.navigation ?? null,
    'data-topbar': layout.topbar ?? null,
    ...(preblurred && { 'data-preblurred-wallpaper': '' }),
  };
}

/**
 * Turn a theme into root attributes and the rules that `@jini-ai/theming/shell.css` reads.
 * A theme with no frame tokens, pictures or layout gets no attributes, so it looks as it always did.
 */
export function themeLook(input: ThemeLookInput, options: ThemeCssOptions = {}): ThemeLook {
  const { attributes, tokensCss, pictureCss } = composeLook(input, options);
  return { attributes, css: tokensCss + pictureCss };
}

/** The look with its pictures' rules apart, for a caller that stores the pictures by themselves. */
export function composeLook({ sheets, layout = {}, backdrop, preblurred }: ThemeLookInput, options: ThemeCssOptions) {
  const framed = !!backdrop || Object.keys(layout).length > 0 || setsToken(sheets, frameToken, options);
  const sharp = backdrop ? preblurred : undefined;
  return {
    attributes: lookAttributes(framed, { backdrop, preblurred: sharp }, layout),
    tokensCss: (framed ? shellTokensCss : '') + (setsToken(sheets, composerToken, options) ? composerCss : ''),
    pictureCss: pictureRules('--canvas-image', backdrop) + pictureRules('--preblurred-wallpaper-image', sharp),
  };
}

export function setLookAttributes(root: Element, attributes: ThemeLook['attributes']): void {
  if (attributes['data-preblurred-wallpaper'] === undefined) root.removeAttribute('data-preblurred-wallpaper');
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
}

/** Put a look on a document's root element. Calling it again replaces the previous look. */
export function applyThemeLook(root: Element, look: ThemeLook): void {
  setLookAttributes(root, look.attributes);
  const document = root.ownerDocument;
  let style = document.getElementById(styleId);
  if (!style) {
    style = document.createElement('style');
    style.id = styleId;
    document.head.append(style);
  }
  style.textContent = look.css;
}
