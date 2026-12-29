import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import { appearanceFirstPaintScript, firstPaintKey } from '../bootstrap.js';
import { startAppearance, type AppearanceBrowserOptions } from '../browser/index.js';
import { defineBuiltInTheme } from '../built-in.js';
import { createAppearance } from '../server/index.js';
import { css, memoryStore } from './fixtures.js';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const plain = defineBuiltInTheme('plain', { manifest: { name: 'Plain' }, css });
const pictured = defineBuiltInTheme('pictured', {
  manifest: { name: 'Pictured', backdrop: { light: 'images/day.png', dark: 'images/night.png' }, layout: { navigation: 'pill' } },
  css: css + ':root[data-color-scheme="dark"] { --bg: #010203; }',
  files: { 'images/day.png': png, 'images/night.png': png },
});
const themes = [plain, pictured] as const;
const palette = { bg: '#e8e8e8', surface: '#ffffff', text: '#222222', muted: '#444444', border: '#bbbbbb',
  primary: '#123456', primaryInk: '#ffffff', success: '#008800', danger: '#cc0000', warning: '#999900' };
const fallback = { light: palette, dark: palette, fonts: { body: 'system-ui', heading: 'serif' } };
const cacheKey = 'first-paint-test';
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function page(storage: [string, string][] = []) {
  const { window: dom } = new JSDOM('<!doctype html><head></head>', { url: 'https://example.test', runScripts: 'outside-only' });
  cleanups.push(() => dom.close());
  for (const [key, value] of storage) dom.localStorage.setItem(key, value);
  const root = dom.document.documentElement;
  const sheets = () => [...dom.document.querySelectorAll<HTMLStyleElement>('style[data-jini-theme-layer]')];
  const paint = () => { dom.eval(appearanceFirstPaintScript({ cacheKey, nonce: 'n' })); };
  return { browser: dom as unknown as Window, dom, root, sheets, paint };
}

async function run(browser: Window, extra: Partial<AppearanceBrowserOptions>, theme = 'pictured') {
  const server = createAppearance(memoryStore(), { themes });
  await server.set({ theme, mode: 'dark' });
  const runtime = startAppearance({
    window: browser, themes, fallback, cacheKey, port: { get: () => server.get(), set: patch => server.set(patch) }, ...extra,
  });
  cleanups.push(runtime.dispose);
  await runtime.ready;
  return runtime;
}

const entries = (browser: Window): [string, string][] =>
  [cacheKey, firstPaintKey(cacheKey)].flatMap(key => {
    const value = browser.localStorage.getItem(key);
    return value === null ? [] : [[key, value] as [string, string]];
  });

describe('first paint', () => {
  it('puts back the painted look before the runtime starts, which then reuses its sheets', async () => {
    const first = page();
    await run(first.browser, { firstPaint: true });

    const next = page(entries(first.browser));
    next.paint();
    expect(next.root.dataset).toMatchObject({ jiniTheme: 'pictured', colorScheme: 'dark', nav: 'pill', shell: '', backdrop: '' });
    expect(next.sheets().map(sheet => sheet.dataset.jiniThemeLayer)).toEqual(['fonts', 'fallback', 'base', 'imported']);
    expect(next.sheets().map(sheet => sheet.nonce)).toEqual(Array(4).fill('n'));
    expect(next.sheets()[3]!.textContent).toContain('--canvas-image: url("data:image/png;base64,');
    expect(next.sheets().map(sheet => sheet.textContent).join('')).toContain('--bg: #010203');

    const painted = next.sheets();
    await run(next.browser, { firstPaint: true });
    expect(next.sheets()).toHaveLength(4);
    expect(new Set(next.sheets())).toEqual(new Set(painted));
  });

  it('leaves pictures out above the budget, and saves nothing unless asked', async () => {
    const small = page();
    await run(small.browser, { firstPaint: { maxChars: 10 } });
    const next = page(entries(small.browser));
    next.paint();
    expect(next.root.dataset.jiniTheme).toBe('pictured');
    expect(next.root.hasAttribute('data-backdrop')).toBe(false);
    expect(next.sheets().map(sheet => sheet.textContent).join('')).not.toContain('data:image');

    const off = page();
    await run(off.browser, {});
    expect(off.browser.localStorage.getItem(firstPaintKey(cacheKey))).toBeNull();
  });

  it('keeps an imported theme\'s picture while the port is still answering', async () => {
    const server = createAppearance(memoryStore(), { themes });
    const encoded = btoa(String.fromCharCode(...png));
    await server.importTheme({ package: {
      manifest: { name: 'Own', backdrop: { light: 'images/day.png', dark: 'images/night.png' } }, css,
      images: { 'images/day.png': encoded, 'images/night.png': encoded },
    } });
    const port = { get: () => server.get(), set: server.set, backdrop: server.backdrop };
    const first = page();
    const runtime = startAppearance({ window: first.browser, themes, fallback, cacheKey, port, firstPaint: true });
    cleanups.push(runtime.dispose);
    await runtime.ready;
    await expect.poll(() => first.root.hasAttribute('data-backdrop')).toBe(true);

    const next = page(entries(first.browser));
    const silent = { ...port, backdrop: () => new Promise<never>(() => {}) };
    const reopened = startAppearance({ window: next.browser, themes, fallback, cacheKey, port: silent, firstPaint: true });
    cleanups.push(reopened.dispose);
    expect(next.root.hasAttribute('data-backdrop')).toBe(true);
  });

  it('paints nothing without a saved look and cannot end its own script element', () => {
    const empty = page();
    empty.paint();
    expect(empty.sheets()).toEqual([]);
    expect(appearanceFirstPaintScript({ cacheKey: '</script><script>' })).not.toContain('</script>');
  });
});

describe('host wallpapers', () => {
  const picture = { light: '/day.webp', dark: '/night.webp' };
  const preblurred = { light: '/day-soft.webp', dark: '/night-soft.webp' };
  const wallpapers = { plain: { picture, preblurred } };

  it('paints the host\'s pictures and their pre-blurred copies, on first paint too', async () => {
    const first = page();
    const runtime = await run(first.browser, { firstPaint: true, wallpapers }, 'plain');
    expect(first.root.dataset).toMatchObject({ backdrop: '', preblurredWallpaper: '' });
    const next = page(entries(first.browser));
    next.paint();
    const painted = next.sheets().map(sheet => sheet.textContent).join('');
    expect(painted).toContain('\n:root { --canvas-image: url("/day.webp"); }');
    expect(painted).not.toContain('\\n');
    expect(painted).toContain('--preblurred-wallpaper-image: url("/night-soft.webp")');
    expect(next.root.hasAttribute('data-preblurred-wallpaper')).toBe(true);
    await runtime.set({ theme: 'pictured' });
    expect(first.root.hasAttribute('data-preblurred-wallpaper')).toBe(false);
  });

  it('drops the copies under an imported layer, which keeps the picture', async () => {
    const server = createAppearance(memoryStore(), { themes });
    await server.importTheme({ name: 'Layer', css: ':root { --bg: #020202; }' });
    const { browser, root } = page();
    const runtime = startAppearance({
      window: browser, themes, fallback, cacheKey, port: { get: () => server.get(), set: server.set }, wallpapers,
    });
    cleanups.push(runtime.dispose);
    await runtime.ready;
    expect(root.hasAttribute('data-backdrop')).toBe(true);
    expect(root.hasAttribute('data-preblurred-wallpaper')).toBe(false);
  });

  it('refreshes saved paint when overrides change a pre-blurred wallpaper filter', async () => {
    const first = page();
    const runtime = await run(first.browser, { firstPaint: true, wallpapers }, 'plain');
    const editor = runtime.getTokenEditor('dark');

    await editor.setToken('--shell-opacity', '40%');
    expect(first.root.hasAttribute('data-preblurred-wallpaper')).toBe(true);
    await editor.setToken('--shell-blur', '18px');
    expect(first.root.hasAttribute('data-backdrop')).toBe(true);
    expect(first.root.hasAttribute('data-preblurred-wallpaper')).toBe(false);
    const next = page(entries(first.browser));
    next.paint();
    expect(next.root.hasAttribute('data-preblurred-wallpaper')).toBe(false);
    expect(next.sheets().map(sheet => sheet.textContent).join('')).toContain('--shell-blur: 18px;');
    await editor.setToken('--shell-blur', null);
    expect(first.root.hasAttribute('data-preblurred-wallpaper')).toBe(true);
  });
});
