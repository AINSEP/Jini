/** @file Universal render entry: the pure-string banner, base/parity CSS and declared-script markup. */
export { renderBanner, resolveCopy, safeHref } from './banner.js';
export type { BannerCopy, BannerCopyInput, ConsentPlacement, RenderBannerConfig, RenderBannerOptions, RenderedBanner } from './banner.js';
export { compileConsentCss, scopedSelector, parityCss } from './css.js';
export type { ConsentAppearanceTokens, ConsentCssProblem, ConsentCssResult } from './css.js';
export { BASE_CSS } from './base-css.js';
export { renderScriptAssets } from './scripts.js';
