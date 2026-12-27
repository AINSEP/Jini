import { splitThemeCss, validateThemeCss, type ThemeCssOptions } from './css.js';
import { themeBridgeCss, type FallbackTheme } from './theme-bridge.js';

export { createJiniFallbackCss, themeBridgeCss, type FallbackTheme } from './theme-bridge.js';

/** Place this sheet after Jini's admin CSS. Font imports must precede the fallback and bridge. */
export function createThemeSheet({ css, theme }: { css: string; theme: FallbackTheme }, options: ThemeCssOptions = {}): string {
  const checked = validateThemeCss(css, options);
  if (!checked.ok) throw new TypeError(checked.error);
  const { imports, rules } = splitThemeCss(css, options);
  return [...imports, themeBridgeCss(theme), rules].join('\n');
}
