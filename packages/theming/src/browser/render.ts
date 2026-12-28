import { defaultAppearance, type AppearanceState, type BuiltInTheme, type ImportedTheme } from '../appearance.js';
import { validateThemeCss } from '../css.js';
import { appearanceBridgeCss, appearanceScope, type FallbackTheme } from '../theme-bridge.js';
import { themeLook, setLookAttributes } from '../look.js';
import type { Scheme } from '../manifest.js';
import { composeThemeLayer, type LookOptions } from '../package.js';
import { bundledAssets } from './assets.js';

const scoped = (rules: readonly string[]) => rules.map(rule => rule.replace(/^:root/, ':root' + appearanceScope)).join('\n');

export type BrowserThemeOptions = LookOptions & {
  /** Pass the same ordered registry as the server. The first theme is the default. */
  themes: readonly [BuiltInTheme, ...BuiltInTheme[]];
  fallback: FallbackTheme;
  /** CSP nonce for the runtime's style elements. */
  nonce?: string;
};

export function activeTheme(state: AppearanceState, options: BrowserThemeOptions) {
  const candidate = state.imported.find(theme => theme.id === state.theme);
  const base = options.themes.find(theme => theme.id === (candidate?.base ?? state.theme));
  // Cached imported CSS has to pass the same policy it passed when it was uploaded.
  const custom = base && candidate && validateThemeCss(candidate.css, options).ok ? candidate : undefined;
  return { base: base ?? options.themes[0], custom };
}

function makeSheet(head: HTMLHeadElement, name: string, nonce: string | undefined): HTMLStyleElement {
  const sheet = head.querySelector<HTMLStyleElement>(`style[data-jini-theme-layer="${name}"]`) ?? head.ownerDocument.createElement('style');
  sheet.dataset.jiniThemeLayer = name;
  if (nonce !== undefined) sheet.nonce = nonce;
  head.append(sheet);
  return sheet;
}

function writeSheet(sheet: HTMLStyleElement, css: string) {
  // Rewriting an unchanged @font-face sheet can restart font downloads.
  if (sheet.textContent !== css) sheet.textContent = css;
}

function composeLayers(base: BuiltInTheme, custom: string | undefined, state: AppearanceState, options: BrowserThemeOptions) {
  const baseLayer = composeThemeLayer([base.css], defaultAppearance, options);
  const importedLayer = composeThemeLayer(custom ? [custom] : [], state, options);
  return {
    imports: [...new Set([...baseLayer.imports, ...importedLayer.imports])].join('\n'),
    base: scoped(baseLayer.rules),
    imported: scoped(importedLayer.rules),
    frameTokens: importedLayer.rules.join('\n'),
  };
}

export function createRenderer(document: Document, options: BrowserThemeOptions) {
  const root = document.documentElement;
  const sheet = (name: string) => makeSheet(document.head, name, options.nonce);
  const fallback = sheet('fallback');
  const fonts = sheet('fonts');
  const baseSheet = sheet('base');
  const imported = sheet('imported');
  const ownAssets = new WeakMap<BuiltInTheme, ReturnType<typeof bundledAssets>>();
  writeSheet(fallback, appearanceBridgeCss(options.fallback));

  function readBundledAssets(theme: BuiltInTheme) {
    const assets = ownAssets.get(theme) ?? bundledAssets(theme, options);
    ownAssets.set(theme, assets);
    return assets;
  }

  return (state: AppearanceState, scheme: Scheme, remote: ReturnType<typeof bundledAssets>, allowImports: boolean) => {
    const { base, custom } = activeTheme(state, options);
    const assets = readBundledAssets(base);
    const layers = composeLayers(base, custom?.css, state, options);
    const currentAssets = pickAssets(custom, assets, remote);
    const frame = themeLook({
      sheets: [base.css, layers.frameTokens],
      layout: custom?.layout ?? base.manifest.layout,
      backdrop: currentAssets.backdrop,
    }, options);

    root.dataset.jiniTheme = custom?.id ?? base.id;
    root.dataset.colorMode = state.mode;
    root.dataset.colorScheme = scheme;
    setLookAttributes(root, frame.attributes);
    writeSheet(fonts, [allowImports ? layers.imports : '', currentAssets.fontCss].join('\n'));
    writeSheet(baseSheet, layers.base);
    writeSheet(imported, layers.imported + '\n' + frame.css);
  };
}

type ThemeAssets = ReturnType<typeof bundledAssets>;

function pickAssets(custom: ImportedTheme | undefined, bundled: ThemeAssets, remote: ThemeAssets): ThemeAssets {
  return {
    backdrop: custom?.backdrop ? remote.backdrop : bundled.backdrop,
    fontCss: custom?.fonts?.length ? remote.fontCss : bundled.fontCss,
  };
}
