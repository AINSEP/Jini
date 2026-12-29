import { defaultAppearance, type AppearanceState, type BuiltInTheme, type ImportedTheme } from '../appearance.js';
import { validateThemeCss } from '../css.js';
import { appearanceBridgeCss, appearanceScope, type FallbackTheme } from '../theme-bridge.js';
import { composeLook, setLookAttributes } from '../look.js';
import type { Scheme } from '../manifest.js';
import type { ThemeBackdrop } from '../images.js';
import { composeThemeLayer, effectiveTokens, resolveToken, type LookOptions } from '../package.js';
import { assetSource, bundledAssets } from './assets.js';
import type { Painted } from './first-paint.js';

const scoped = (rules: readonly string[]) => rules.map(rule => rule.replace(/^:root/, ':root' + appearanceScope)).join('\n');

/** Pictures a host serves itself, as addresses the page can load, for one built-in theme. */
export type ThemeWallpaper = {
  /** Used in place of the theme's bundled pictures. */
  picture?: ThemeBackdrop;
  /** Pre-blurred copies, used while the theme itself is active. See `ThemeLookInput.preblurred`. */
  preblurred?: ThemeBackdrop;
};

export type BrowserThemeOptions = LookOptions & {
  /** Keyed by built-in theme ID. */
  wallpapers?: Readonly<Record<string, ThemeWallpaper>>;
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

  return (state: AppearanceState, scheme: Scheme, remote: ReturnType<typeof bundledAssets>, allowImports: boolean): Painted => {
    const { base, custom } = activeTheme(state, options);
    const assets = readBundledAssets(base);
    const layers = composeLayers(base, custom?.css, state, options);
    const wallpaper = options.wallpapers?.[base.id];
    const { preblurred, ...currentAssets } = paintedPictures(custom, assets, remote, wallpaper);
    const frame = composeLook({
      sheets: [base.css, layers.frameTokens],
      layout: custom?.layout ?? base.manifest.layout,
      backdrop: currentAssets.backdrop, preblurred: usablePreblurred(preblurred, base, layers.frameTokens, state, options),
    }, options);

    root.dataset.jiniTheme = custom?.id ?? base.id;
    root.dataset.colorMode = state.mode;
    root.dataset.colorScheme = scheme;
    setLookAttributes(root, frame.attributes);
    writeSheet(fonts, [allowImports ? layers.imports : '', currentAssets.fontCss].join('\n'));
    writeSheet(baseSheet, layers.base);
    writeSheet(imported, layers.imported + '\n' + frame.tokensCss + frame.pictureCss);
    return paintedLook({ base, custom }, state, frame.attributes, {
      layers: [['fallback', fallback.textContent ?? ''], ['base', layers.base], ['imported', layers.imported + '\n' + frame.tokensCss]],
      assets: { source: assetSource(custom), fontCss: currentAssets.fontCss, backdrop: currentAssets.backdrop, preblurred },
    });
  };
}

function paintedLook({ base, custom }: ReturnType<typeof activeTheme>, state: AppearanceState,
  frame: Record<string, string | null>, { layers, assets }: Pick<Painted, 'layers' | 'assets'>): Painted {
  return {
    attributes: { 'data-jini-theme': custom?.id ?? base.id, 'data-color-mode': state.mode, ...presentAttributes(frame) },
    layers, assets,
  };
}

type ThemeAssets = ReturnType<typeof bundledAssets>;

const panelFilters = ['--shell-blur', '--shell-saturate', '--shell-brightness'];

function usablePreblurred(pictures: ThemeBackdrop | undefined, base: BuiltInTheme, layer: string, state: AppearanceState,
  options: BrowserThemeOptions): ThemeBackdrop | undefined {
  if (!pictures || !state.tokenOverrides?.[base.id]) return pictures;
  // A pre-blurred copy already has the base theme's filters baked in. First paint can use either scheme.
  const unchanged = (['light', 'dark'] as const).every(mode => {
    const original = effectiveTokens([base.css], mode, options);
    const current = effectiveTokens([base.css, layer], mode, options);
    return panelFilters.every(name => resolveToken(original, name) === resolveToken(current, name));
  });
  return unchanged ? pictures : undefined;
}

const presentAttributes = (attributes: Record<string, string | null>): Record<string, string> =>
  Object.fromEntries(Object.entries(attributes).flatMap(([name, value]) => value === null ? [] : [[name, value]]));

function paintedPictures(custom: ImportedTheme | undefined, bundled: ThemeAssets, remote: ThemeAssets,
  { picture, preblurred }: ThemeWallpaper = {}) {
  const assets = pickAssets(custom, { ...bundled, backdrop: picture ?? bundled.backdrop }, remote);
  // A layer on top may change the picture or its filters, which the copies were made from.
  return { ...assets, preblurred: !custom && assets.backdrop ? preblurred : undefined };
}

function pickAssets(custom: ImportedTheme | undefined, bundled: ThemeAssets, remote: ThemeAssets): ThemeAssets {
  return {
    backdrop: custom?.backdrop ? remote.backdrop : bundled.backdrop,
    fontCss: custom?.fonts?.length ? remote.fontCss : bundled.fontCss,
  };
}
