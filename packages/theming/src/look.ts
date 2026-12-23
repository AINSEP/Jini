import type { ThemeCssOptions } from './css.js';
import type { ThemeBackdrop, ThemeLayout } from './images.js';
import { readThemeTokens } from './package.js';

/** What a host puts on the root element for the active theme. A null attribute is removed. */
export type ThemeLook = {
  attributes: Record<'data-shell' | 'data-backdrop' | 'data-nav' | 'data-topbar', string | null>;
  /** Sets --canvas-image for both colour modes; empty when the theme has no pictures. */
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
 * Turn a theme into root attributes and the picture rule that `@jini-ai/theming/shell.css` reads.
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
    css: canvasCss(backdrop),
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
