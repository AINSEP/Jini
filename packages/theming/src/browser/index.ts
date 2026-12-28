import { afterSettled } from '@jini-ai/core/errors/idioms';
import type { AppearancePatch, AppearanceState, ImportedTheme } from '../appearance.js';
import { validateThemeCss } from '../css.js';
import type { ThemeBackdrop } from '../images.js';
import type { Scheme } from '../manifest.js';
import { readTokenOverrides } from '../token-overrides.js';
import { assetSource, fontFaceCss, safeBackdrop, type BrowserAssetPort } from './assets.js';
import { readAppearanceCache, writeAppearanceCache } from './cache.js';
import { activeTheme, createRenderer, type BrowserThemeOptions } from './render.js';

export type { BrowserThemeFont } from './assets.js';

export type AppearanceBrowserPort = BrowserAssetPort & {
  get(): Promise<AppearanceState>;
  set(patch: AppearancePatch): Promise<AppearanceState>;
  /** Subscribe to invalidations from the host's existing assistant or server transport. */
  subscribe?(invalidate: () => void): () => void;
};

export type AppearanceBrowserOptions = BrowserThemeOptions & {
  /** Scope this key to the app and appearance store, including the account when applicable. */
  cacheKey: string;
  port: AppearanceBrowserPort;
  window?: Window;
  /**
   * False paints the cached look without following it, for a preview window: no server read at
   * startup, no invalidation or other-tab listeners. Imported fonts and pictures still load through
   * the port, and explicit set, update and refresh calls still work. Defaults to true.
   */
  live?: boolean;
  /** Cache, background refresh and asset failures preserve the currently painted look. */
  onError?(error: unknown): void;
};

export type AppearanceSnapshot = { state: AppearanceState; scheme: Scheme };

export type BrowserAppearance = {
  /** Settles after the first server reconciliation attempt. The cached look paints synchronously. */
  ready: Promise<void>;
  getSnapshot(): AppearanceSnapshot;
  subscribe(listener: () => void): () => void;
  set(patch: AppearancePatch): Promise<void>;
  /** Accept the state returned by an authorized mutation, such as an import or removal. */
  update(action: () => Promise<AppearanceState>): Promise<void>;
  refresh(): Promise<void>;
  dispose(): void;
};

type ActiveAssets = { fontCss: string; backdrop: ThemeBackdrop | undefined };

function createAssetLoader(options: AppearanceBrowserOptions, repaint: () => void) {
  let assets: ActiveAssets = { fontCss: '', backdrop: undefined };
  let key: string | undefined;
  let revision = 0;

  function load<T>(request: () => Promise<T>, accept: (response: T) => Partial<ActiveAssets>) {
    const pending = revision;
    void Promise.resolve().then(request).then(response => {
      // An asset response can arrive after switching away or disposing the controller.
      if (pending !== revision) return;
      assets = { ...assets, ...accept(response) };
      repaint();
    }).catch((error: unknown) => {
      if (pending !== revision) return;
      key = undefined; // The next reconciliation can retry a transient asset failure.
      options.onError?.(error);
    });
  }

  function select(theme: ImportedTheme | undefined) {
    const next = assetSource(theme);
    if (next === key) return;
    key = next;
    revision++;
    assets = { fontCss: '', backdrop: undefined };
    const { port } = options;
    if (theme?.fonts?.length && port.fonts) {
      load(() => port.fonts!({ id: theme.id }), ({ fonts }) => ({ fontCss: fontFaceCss(fonts, options) }));
    }
    if (theme?.backdrop && port.backdrop) {
      load(() => port.backdrop!({ id: theme.id }), ({ backdrop }) => ({ backdrop: safeBackdrop(backdrop, options) }));
    }
  }

  return { select, get: () => assets, dispose: () => { revision++; } };
}

function schemeFor(state: AppearanceState, media: MediaQueryList | undefined): Scheme {
  if (state.mode !== 'system') return state.mode;
  return media?.matches ? 'dark' : 'light';
}

function validatedState(state: AppearanceState, options: AppearanceBrowserOptions): AppearanceState {
  // The service and cache both pass through token validation before reaching CSS generation.
  return { ...state, ...(state.tokenOverrides && {
    tokenOverrides: readTokenOverrides(state.tokenOverrides, id => id === state.theme, options),
  }) };
}

function checkRegistry(options: AppearanceBrowserOptions) {
  if (!options.themes[0]) throw new TypeError('Provide at least one built-in theme.');
  for (const theme of options.themes) {
    const checked = validateThemeCss(theme.css, options);
    if (!checked.ok) throw new TypeError(checked.error);
  }
}

/** Paint immediately, then follow authorized server settings, other tabs and system mode. */
export function startAppearance(options: AppearanceBrowserOptions): BrowserAppearance {
  checkRegistry(options);
  const browser = options.window ?? window;
  const { document } = browser;
  const render = createRenderer(document, options);
  const media = browser.matchMedia?.('(prefers-color-scheme: dark)');
  const report = (error: unknown) => options.onError?.(error);
  const start = readAppearanceCache(browser, options.cacheKey, options, report);
  const observers = new Set<() => void>();
  let snapshot = { state: start, scheme: schemeFor(start, media) };
  let disposed = false;
  let serial = Promise.resolve();
  const repaint = () => render(snapshot.state, snapshot.scheme, assets.get(), document.readyState === 'complete');
  const assets = createAssetLoader(options, repaint);

  function paint(state: AppearanceState) {
    snapshot = { state, scheme: schemeFor(state, media) };
    assets.select(activeTheme(state, options).custom);
    repaint();
    for (const observer of observers) observer();
  }

  function update(action: () => Promise<AppearanceState>, publish = true): Promise<void> {
    const next = serial.then(async () => {
      if (disposed) return;
      const state = validatedState(await action(), options);
      // A host can tear down the controller while a request is still in flight.
      if (disposed) return;
      if (publish) writeAppearanceCache(browser, options.cacheKey, state, report);
      paint(state);
    });
    serial = afterSettled({ promise: next }); // Keep the queue usable. The caller still receives the rejection.
    return next;
  }

  const refresh = () => update(() => options.port.get());
  const background = (work: Promise<void>) => work.catch(report);
  const onStorage = (event: StorageEvent) => {
    // A remote write is already published. Reading it back must not echo it to other tabs.
    if (event.key === options.cacheKey || event.key === null) void background(update(() => options.port.get(), false));
  };
  const onSystem = () => {
    if (snapshot.state.mode === 'system') paint(snapshot.state);
  };

  paint(start);
  const live = options.live ?? true;
  const stop = followBrowser(browser, media, { repaint, onSystem, ...(live && { onStorage }) });
  const unsubscribe = live ? options.port.subscribe?.(() => { void background(refresh()); }) : undefined;

  return {
    ready: live ? background(refresh()) : Promise.resolve(), getSnapshot: () => snapshot, refresh,
    set: patch => update(() => options.port.set(patch)),
    update: action => update(action),
    subscribe(listener) {
      observers.add(listener);
      return () => observers.delete(listener);
    },
    dispose() {
      disposed = true;
      assets.dispose();
      observers.clear();
      stop();
      unsubscribe?.();
    },
  };
}

function followBrowser(browser: Window, media: MediaQueryList | undefined, { repaint, onStorage, onSystem }: {
  repaint: () => void;
  onStorage?: (event: StorageEvent) => void;
  onSystem: () => void;
}): () => void {
  // Remote font imports can hold up window.load. Add them only after initial document loading.
  browser.addEventListener('load', repaint, { once: true });
  if (onStorage) browser.addEventListener('storage', onStorage);
  media?.addEventListener('change', onSystem);
  return () => {
    browser.removeEventListener('load', repaint);
    if (onStorage) browser.removeEventListener('storage', onStorage);
    media?.removeEventListener('change', onSystem);
  };
}
