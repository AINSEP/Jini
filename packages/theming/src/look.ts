import type { ThemeCssOptions } from './css.js';
import { themeTokens } from './contract.js';
import type { ThemeBackdrop, ThemeLayout } from './images.js';
import { readThemeTokens } from './package.js';

/** What a host puts on the root element for the active theme. A null attribute is removed. */
export type ThemeLook = {
  attributes: Record<'data-shell' | 'data-backdrop' | 'data-nav' | 'data-topbar', string | null>;
  /** Hands the theme's tokens and pictures to shell.css; empty when the theme asks for no frame. */
  css: string;
};

export type ThemeLookInput = {
  /** The active theme's sheets, base first. */
  sheets: readonly string[];
  layout?: ThemeLayout | undefined;
  /** Addresses the page can load (a bundled asset URL or a data: URL), not package paths. */
  backdrop?: ThemeBackdrop | undefined;
};

const frameToken = /^--(?:shell-|float-|card-sheen$|canvas-(?:from|to|glow)$)/;
const styleId = 'jini-theme-look';

function setsFrameTokens(sheets: readonly string[], options: ThemeCssOptions): boolean {
  return sheets.some(sheet => Object.values(readThemeTokens(sheet, options))
    .some(block => [...block.keys()].some(name => frameToken.test(name))));
}

/** A quoted CSS string; line breaks cannot appear inside one, so they are dropped. */
const cssUrl = (url: string): string => `url("${url.replace(/[\r\n\f]/g, '').replace(/["\\]/g, '\\$&')}")`;

function canvasCss(backdrop: ThemeBackdrop | undefined): string {
  if (!backdrop) return '';
  return `:root { --canvas-image: ${cssUrl(backdrop.light)}; }\n`
    + `:root[data-color-scheme="dark"] { --canvas-image: ${cssUrl(backdrop.dark)}; }\n`;
}

/**
 * shell.css reads only --jini-theming-* names, so themes keep writing the plain token names. A token
 * the theme leaves out stays unset here too, and shell.css falls back as if it had read the plain one.
 */
const shellTokens: readonly string[] = ['--bg', '--surface', '--border-strong', '--highlight', '--highlight-ink', '--nav-bg',
  '--canvas-image', ...themeTokens.filter(token => token.group === 'Frame').map(token => token.name)];
const shellTokensCss = `:root {\n${shellTokens.map(name => `  --jini-theming-${name.slice(2)}: var(${name});\n`).join('')}}\n`;

/**
 * Turn a theme into root attributes and the rules that `@jini-ai/theming/shell.css` reads.
 * A theme with no frame tokens, pictures or layout gets no attributes, so it looks as it always did.
 */
export function themeLook({ sheets, layout = {}, backdrop }: ThemeLookInput, options: ThemeCssOptions = {}): ThemeLook {
  const framed = !!backdrop || Object.keys(layout).length > 0 || setsFrameTokens(sheets, options);
  return {
    attributes: {
      'data-shell': framed ? '' : null,
      'data-backdrop': backdrop ? '' : null,
      'data-nav': layout.navigation ?? null,
      'data-topbar': layout.topbar ?? null,
    },
    css: framed ? shellTokensCss + canvasCss(backdrop) : '',
  };
}

/** Put a look on a document's root element. Calling it again replaces the previous look. */
export function applyThemeLook(root: Element, look: ThemeLook): void {
  for (const [name, value] of Object.entries(look.attributes)) {
    if (value === null) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
  const document = root.ownerDocument;
  let style = document.getElementById(styleId);
  if (!style) {
    style = document.createElement('style');
    style.id = styleId;
    document.head.append(style);
  }
  style.textContent = look.css;
}
