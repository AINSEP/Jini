import { afterEach, expect, it, vi } from 'vitest';
import { isStaleChunkError, loadBrowserChunk, tryReloadStaleChunk } from '../stale-chunk.js';

afterEach(() => vi.restoreAllMocks());

it.each([
  new TypeError('Failed to fetch dynamically imported module: /old.js'),
  new TypeError('Importing a module script failed.'),
  new TypeError('error loading dynamically imported module: /old.js'),
  new Error('Loading chunk 52 failed.'),
  new Error('Loading CSS chunk 52 failed.'),
  new Error('Unable to preload CSS for /assets/editor-old.css'),
  Object.assign(new Error('request failed'), { name: 'ChunkLoadError' }),
])('recognizes a failed chunk import (%s)', error => {
  expect(isStaleChunkError(error)).toBe(true);
});

it.each([undefined, 'Loading chunk 52 failed', new TypeError('Failed to fetch'), new Error('Permission denied')])(
  'leaves unrelated errors alone (%s)', error => expect(isStaleChunkError(error)).toBe(false),
);

it('reloads at most once per URL within 30 seconds', () => {
  const values = new Map<string, string>();
  const browser = {
    location: { href: 'https://example.test/a', reload: vi.fn() },
    sessionStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    },
  };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  expect(tryReloadStaleChunk(browser)).toBe(true);
  clock.mockReturnValue(30_999);
  expect(tryReloadStaleChunk(browser)).toBe(false);
  expect(browser.location.reload).toHaveBeenCalledTimes(1);
  browser.location.href = 'https://example.test/b';
  expect(tryReloadStaleChunk(browser)).toBe(true);
  browser.location.href = 'https://example.test/a';
  clock.mockReturnValue(31_000);
  expect(tryReloadStaleChunk(browser)).toBe(true);
  expect(browser.location.reload).toHaveBeenCalledTimes(3);
});

it('never reloads a hidden page, nor any page when a chunk fails to load', async () => {
  const browser = {
    document: { visibilityState: 'hidden' },
    location: { href: 'https://example.test/a', reload: vi.fn() },
    sessionStorage: { getItem: () => null, setItem: () => {} },
  };
  expect(tryReloadStaleChunk(browser)).toBe(false);
  const failure = new Error('Unable to preload CSS for /assets/editor-old.css');
  await expect(loadBrowserChunk(async () => { throw failure; }, { ...browser, document: { visibilityState: 'visible' } })).rejects.toBe(failure);
  expect(browser.location.reload).not.toHaveBeenCalled();
});

it('leaves manual recovery available if session storage is unavailable', () => {
  const browser = {
    location: { href: 'https://example.test/a', reload: vi.fn() },
    get sessionStorage(): never { throw new Error('Storage blocked'); },
  };
  expect(tryReloadStaleChunk(browser)).toBe(false);
  expect(browser.location.reload).not.toHaveBeenCalled();
});
