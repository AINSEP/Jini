import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineBuiltInTheme } from '../built-in.js';
import { startAppearance, type AppearanceBrowserOptions, type AppearanceBrowserPort, type BrowserAppearance, type BrowserThemeFont } from '../browser/index.js';
import type { BuiltInTheme, AppearanceState, AppearancePatch } from '../appearance.js';
import type { ThemeBackdrop } from '../images.js';
import { createAppearance } from '../server/index.js';
import { css, fontBytes, fontPath, memoryStore } from './fixtures.js';

const plain = defineBuiltInTheme('plain', { manifest: { name: 'Plain' }, css });
const framed = defineBuiltInTheme('framed', {
  manifest: { name: 'Framed', layout: { navigation: 'pill', topbar: 'separate' } },
  css: css + ':root { --shell-gap: 20px; --panel-tint: #222222; --float-blur: 12px; }',
});
const themes = [plain, framed] as const;
const palette = { bg: '#e8e8e8', surface: '#ffffff', text: '#222222', muted: '#444444', border: '#bbbbbb',
  primary: '#123456', primaryInk: '#ffffff', success: '#008800', danger: '#cc0000', warning: '#999900' };
const fallback = { light: palette, dark: { ...palette, bg: '#080808' }, fonts: { body: 'system-ui', heading: 'serif' } };
const cacheKey = 'appearance-test';
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup(port: AppearanceBrowserPort, cache?: object, registry: readonly [BuiltInTheme, ...BuiltInTheme[]] = themes,
  extra: Partial<AppearanceBrowserOptions> = {}) {
  const { window: dom } = new JSDOM('<!doctype html>', { url: 'https://example.test' });
  cleanups.push(() => dom.close());
  const browser = dom as unknown as Window;
  const media = new dom.EventTarget();
  Object.assign(media, { matches: false });
  browser.matchMedia = () => media as unknown as MediaQueryList;
  if (cache) browser.localStorage.setItem(cacheKey, JSON.stringify(cache));

  const fontChoices = [{ id: 'reader', label: 'Reader', family: 'Sample Serif' }];
  const runtime = startAppearance({ window: browser, themes: registry, fallback, cacheKey, port, fontChoices, nonce: 'appearance', ...extra });
  cleanups.push(runtime.dispose);
  const sheets = () => Array.from(browser.document.querySelectorAll<HTMLStyleElement>('style[data-jini-theme-layer]'));
  return { runtime, browser, dom, media, root: browser.document.documentElement, sheets };
}

function waitForTheme(runtime: BrowserAppearance, id: string): Promise<void> {
  return new Promise(resolve => {
    const stop = runtime.subscribe(() => {
      if (runtime.getSnapshot().state.theme !== id) return;
      stop();
      resolve();
    });
  });
}

describe('appearance browser runtime', () => {
  it('paints cached tokens, choices and frame synchronously before reconciling with the server', async () => {
    const server = createAppearance(memoryStore(), { themes });
    const get = vi.fn(() => server.get());
    const { root, runtime, sheets } = setup({ get, set: patch => server.set(patch) }, {
      version: 1, theme: 'custom', mode: 'dark', font: 'reader', accent: '#e03020',
      custom: { id: 'custom', base: 'framed', name: 'Custom', css: ':root { --shell-gap: 8px; --bg: #dedede; }' },
      tokenOverrides: { custom: { dark: { '--shell-opacity': '60%' } } },
    });

    expect(get).not.toHaveBeenCalled();
    expect(root.dataset).toMatchObject({ jiniTheme: 'custom', colorScheme: 'dark', nav: 'pill', topbar: 'separate' });
    expect(sheets().map(sheet => sheet.dataset.jiniThemeLayer)).toEqual(['fallback', 'fonts', 'base', 'imported']);
    expect(sheets().map(sheet => sheet.nonce)).toEqual(Array(4).fill('appearance'));
    expect(sheets()[0]?.textContent).toContain('--jini-theme-overlay-bg: var(--overlay)');
    expect(sheets()[0]?.textContent).toContain('--overlay: rgb(0 0 0 / 0.45)');
    expect(sheets()[2]?.textContent).toContain('--shell-gap: 20px');
    expect(sheets()[3]?.textContent).toMatch(/\[data-color-scheme="dark"\]\s*\{[^}]*--bg: #dedede;/);
    expect(sheets()[3]?.textContent).toContain('--highlight: #e03020');
    expect(sheets()[3]?.textContent).toContain("--font-ui: 'Sample Serif',");
    expect(sheets()[3]?.textContent).toContain('--shell-opacity: 60%');

    await runtime.ready;
    expect(root.dataset).toMatchObject({ jiniTheme: 'plain', colorScheme: 'light' });
    expect(root.hasAttribute('data-shell')).toBe(false);
    expect(root.hasAttribute('data-nav')).toBe(false);
    expect(sheets()[3]?.textContent).not.toContain('--highlight: #e03020');
    expect(sheets()[3]?.textContent).not.toContain('Sample Serif');
  });

  it('follows local changes, a different tab, assistant invalidations and system color mode', async () => {
    const server = createAppearance(memoryStore(), { themes });
    let invalidate = () => {};
    const write = vi.fn((patch: AppearancePatch) => server.set(patch));
    const stop = vi.fn();
    const { runtime, root, browser, dom, media } = setup({
      get: () => server.get(), set: write,
      subscribe(listener) { invalidate = listener; return stop; },
    });
    await runtime.ready;

    await runtime.set({ theme: 'framed' });
    expect(write).toHaveBeenCalledExactlyOnceWith({ theme: 'framed' });
    expect(root.dataset.jiniTheme).toBe('framed');
    expect(JSON.parse(browser.localStorage.getItem(cacheKey)!).theme).toBe('framed');

    const otherTab = waitForTheme(runtime, 'plain');
    await server.set({ theme: 'plain' });
    browser.dispatchEvent(new dom.StorageEvent('storage', { key: cacheKey }));
    await otherTab;
    expect(root.dataset.jiniTheme).toBe('plain');

    const assistant = waitForTheme(runtime, 'framed');
    await server.set({ theme: 'framed' });
    invalidate();
    await assistant;
    expect(root.dataset.jiniTheme).toBe('framed');

    Object.assign(media, { matches: true });
    media.dispatchEvent(new dom.Event('change'));
    expect(runtime.getSnapshot().scheme).toBe('dark');
    expect(root.dataset.colorScheme).toBe('dark');
    runtime.dispose();
    expect(stop).toHaveBeenCalled();
  });

  it('exposes current token values and headless override and reset actions', async () => {
    const server = createAppearance(memoryStore(), { themes });
    const { runtime, sheets } = setup({ get: () => server.get(), set: patch => server.set(patch) });
    await runtime.ready;
    await server.importTheme({ css: ':root { --r-sm: 11px; --custom-size: 2px; }', name: 'Custom' });
    await runtime.refresh();
    const active = runtime.getSnapshot().state.theme;
    const row = (name: string, mode: 'light' | 'dark' = 'dark') =>
      runtime.getTokenEditor(mode).tokens.find(token => token.name === name);
    const editor = runtime.getTokenEditor('dark');
    expect(editor).toMatchObject({ themeId: active, mode: 'dark' });
    expect(row('--r-sm')).toMatchObject({ value: '11px' });
    expect(row('--custom-size')).toMatchObject({ value: '2px' });
    expect(row('--r-control')).toMatchObject({ value: '8px' });
    expect(row('--bg')).toMatchObject({ value: '#ffffff' });
    await editor.setToken('--r-sm', '16px');
    expect(row('--r-sm')).toMatchObject({ value: '16px', override: '16px' });
    expect(row('--r-sm', 'light')).toMatchObject({ value: '11px' });
    expect(sheets()[3]?.textContent).toMatch(/\[data-color-scheme="dark"\]\s*\{[^}]*--r-sm: 16px;/);
    expect(runtime.getSnapshot().scheme).toBe('light');
    await editor.setToken('--r-sm', null);
    expect(row('--r-sm')?.override).toBeUndefined();
    expect(row('--r-sm')?.value).toBe('11px');
    await runtime.getTokenEditor('light').setToken('--surface', 'rgb(255 255 255 / 0.6)');
    await editor.setToken('--shell-opacity', '45%');
    await editor.reset();
    expect(row('--surface', 'light')?.value).toBe('#ffffff');
    expect(row('--shell-opacity')?.override).toBeUndefined();
  });

  it('ignores an obsolete picture while preserving the validated fallback when cache data is damaged', async () => {
    const server = createAppearance(memoryStore(), { themes });
    const old: AppearanceState = {
      ...await server.get(), theme: 'custom',
      imported: [{ id: 'custom', base: 'framed', name: 'Custom', css: ':root { --bg: #101010; }',
        backdrop: { light: 'images/light.webp', dark: 'images/dark.webp' } }],
    };
    const { promise, resolve } = Promise.withResolvers<{ backdrop: ThemeBackdrop }>();
    const backdrop = vi.fn(() => promise);
    const { root, runtime, sheets } = setup({ get: async () => old, set: patch => server.set(patch), backdrop }, {
      version: 1, theme: 'bad', mode: 'system', custom: { id: 'bad', name: 'Bad', base: 'plain', css: 'body { color: red; }' },
      tokenOverrides: { plain: { light: { '--bg': '#010101 !important' } } },
    });
    expect(root.dataset.jiniTheme).toBe('plain');
    expect(sheets()[3]?.textContent).not.toContain('#010101');
    await runtime.ready;
    expect(backdrop).toHaveBeenCalledWith({ id: 'custom' });

    await runtime.set({ theme: 'plain' });
    resolve({ backdrop: { light: 'data:image/webp;base64,YWJj', dark: 'data:image/webp;base64,YWJj' } });
    await promise;
    expect(root.hasAttribute('data-backdrop')).toBe(false);
    expect(sheets()[3]?.textContent).not.toContain('data:image');
  });

  it('registers manifest font data for immediate use and includes it in the server export', async () => {
    const font = { file: fontPath, family: 'Sample', weight: '400', style: 'normal' };
    const bytes = fontBytes();
    const builtIn = defineBuiltInTheme('with-font', {
      manifest: { name: 'With font', fonts: [font] }, css, files: { [fontPath]: bytes },
    });
    const server = createAppearance(memoryStore(), { themes: [builtIn, plain] });
    const { runtime, sheets } = setup({ get: () => server.get(), set: patch => server.set(patch) }, undefined, [builtIn, plain]);
    expect(sheets()[1]?.textContent).toContain("font-family: 'Sample'");
    expect(sheets()[1]?.textContent).toContain(Buffer.from(bytes).toString('base64'));
    const exported = await server.exportActive();
    expect(exported.manifest.fonts).toEqual([font]);
    expect(exported.fonts).toEqual({ [fontPath]: Buffer.from(bytes).toString('base64') });
    await runtime.set({ theme: 'plain' });
    expect(sheets()[1]?.textContent).not.toContain('@font-face');
  });

  it('exports an older built-in registration whose manifest omits fonts', async () => {
    const legacy = { id: 'legacy', manifest: JSON.parse('{"name":"Legacy","schemes":["light","dark"]}'), css };
    const server = createAppearance(memoryStore(), { themes: [legacy] });
    const exported = await server.exportActive();
    expect(exported.manifest.fonts).toEqual([]);
    expect(exported.fonts).toEqual({});
  });

  it('paints only the cache in a preview window, until asked to change', async () => {
    const server = createAppearance(memoryStore(), { themes });
    const get = vi.fn(() => server.get());
    const subscribe = vi.fn(() => () => {});
    const { runtime, root, browser, dom } = setup({ get, set: patch => server.set(patch), subscribe },
      { version: 1, theme: 'framed', mode: 'light' }, themes, { live: false });
    await runtime.ready;
    browser.dispatchEvent(new dom.StorageEvent('storage', { key: cacheKey }));
    await Promise.resolve();
    expect(root.dataset.jiniTheme).toBe('framed');
    expect(get).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    await runtime.set({ theme: 'plain' });
    expect(root.dataset.jiniTheme).toBe('plain');
  });

  it('drops a font reply that arrives after switching to another theme', async () => {
    const server = createAppearance(memoryStore(), { themes });
    const old: AppearanceState = {
      ...await server.get(), theme: 'custom',
      imported: [{ id: 'custom', base: 'plain', name: 'Custom', css: ':root { --bg: #101010; }',
        fonts: [{ family: 'Late', weight: '400', style: 'normal', file: 'fonts/0.woff2' }] }],
    };
    const { promise, resolve } = Promise.withResolvers<{ fonts: BrowserThemeFont[] }>();
    const fonts = vi.fn(() => promise);
    const { runtime, sheets } = setup({ get: async () => old, set: patch => server.set(patch), fonts });
    await runtime.ready;
    expect(fonts).toHaveBeenCalledWith({ id: 'custom' });

    await runtime.set({ theme: 'framed' });
    resolve({ fonts: [{ family: 'Late', weight: '400', style: 'normal', data: 'YWJj' }] });
    await promise;
    await new Promise(done => setTimeout(done, 0));
    expect(sheets()[1]?.textContent).not.toContain('Late');
  });
});
