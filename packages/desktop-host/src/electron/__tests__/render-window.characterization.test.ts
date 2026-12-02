import { describe, expect, it } from 'vitest';
import { withRenderWindow } from '../render-window.js';
import { createFakeBrowserWindowFactory } from '../testing.js';
import type { ElectronBrowserWindowFactory, ElectronBrowserWindowOptions } from '../electron-surfaces.js';
import type { RenderOptions } from '../../render-service.js';

describe('hidden-window allocation and lifetime before extraction', () => {
  it.each([
    [{}, { show: false, width: 1024, height: 768, webPreferences: { javascript: true } }],
    [{ viewport: { width: 0, height: 0 } },
      { show: false, width: 0, height: 0, webPreferences: { javascript: true } }],
    [{ viewport: { width: 375, height: 812 } },
      { show: false, width: 375, height: 812, webPreferences: { javascript: true } }],
  ] satisfies Array<[RenderOptions, ElectronBrowserWindowOptions]>)('preserves native allocation options %j', async (options, expected) => {
    const fake = createFakeBrowserWindowFactory({});
    const seen: unknown[] = [];
    const factory: ElectronBrowserWindowFactory = (required, optional) => {
      seen.push([required, optional]);
      return fake.factory(required, optional);
    };
    expect(await withRenderWindow({ createBrowserWindow: factory, url: 'https://example.test/', options, run: async () => 'rendered' })).toBe('rendered');
    expect(seen).toEqual([[{}, expected]]);
    expect(fake.windows[0]!.isDestroyed()).toBe(true);
  });

  it('rejects an already aborted render before allocating a window', async () => {
    const fake = createFakeBrowserWindowFactory({});
    const controller = new AbortController();
    controller.abort();
    await expect(withRenderWindow({ createBrowserWindow: fake.factory, url: 'https://example.test/', options: { signal: controller.signal }, run: async () => 'unused' }))
      .rejects.toMatchObject({ code: 'aborted', message: 'render aborted before starting' });
    expect(fake.windows).toEqual([]);
  });

  it('destroys the window after preparation fails and preserves the error', async () => {
    const fake = createFakeBrowserWindowFactory({});
    const error = new Error('preparation failed');
    await expect(withRenderWindow({ createBrowserWindow: fake.factory, url: 'https://example.test/', options: {},
      prepare: async () => { throw error; }, run: async () => 'unused' })).rejects.toBe(error);
    expect(fake.windows[0]!.isDestroyed()).toBe(true);
  });

  it('does not destroy a window twice when preparation already destroyed it', async () => {
    const fake = createFakeBrowserWindowFactory({});
    let destroys = 0;
    const factory: ElectronBrowserWindowFactory = (required, options) => {
      const win = fake.factory(required, options);
      const destroy = win.destroy.bind(win);
      win.destroy = () => { destroys++; destroy(); };
      return win;
    };
    await expect(withRenderWindow({ createBrowserWindow: factory, url: 'https://example.test/', options: {},
      prepare: async win => { win.destroy(); }, run: async () => 'unused' })).rejects.toMatchObject({
      code: 'aborted', message: 'render aborted during preparation',
    });
    expect(destroys).toBe(1);
  });

  it('does not load or render when the signal aborts as preparation completes', async () => {
    const fake = createFakeBrowserWindowFactory({});
    const controller = new AbortController();
    const loads: Array<{ url: string }> = [];
    const renders: unknown[] = [];
    const destroyedBeforeAbort: boolean[] = [];
    const factory: ElectronBrowserWindowFactory = (required, options) => {
      const win = fake.factory(required, options);
      win.loadURL = async input => { loads.push(input); };
      return win;
    };
    const pending = withRenderWindow({
      createBrowserWindow: factory, url: 'https://example.test/cancelled', options: { signal: controller.signal },
      prepare: async win => {
        // Yield so the deadline wrapper has attached its abort listener before cancellation.
        await Promise.resolve();
        destroyedBeforeAbort.push(win.isDestroyed());
        controller.abort();
      },
      run: async win => { renders.push(win); return 'unused'; },
    });

    await expect(pending).rejects.toMatchObject({ name: 'RenderServiceError', code: 'aborted', message: 'render aborted' });
    expect(destroyedBeforeAbort).toEqual([false]);
    expect(loads).toEqual([]);
    expect(renders).toEqual([]);
    expect(fake.windows[0]!.isDestroyed()).toBe(true);
  });

  it('loads and renders after preparation with a live signal, then destroys the window', async () => {
    const fake = createFakeBrowserWindowFactory({});
    const controller = new AbortController();
    const steps: unknown[] = [];
    const factory: ElectronBrowserWindowFactory = (required, options) => {
      const win = fake.factory(required, options);
      win.loadURL = async input => { steps.push(['load', input, win.isDestroyed()]); };
      return win;
    };

    expect(await withRenderWindow({
      createBrowserWindow: factory, url: 'https://example.test/live', options: { signal: controller.signal },
      prepare: async win => { steps.push(['prepare', win]); },
      run: async win => { steps.push(['render', win, win.isDestroyed()]); return 'rendered'; },
    })).toBe('rendered');
    expect(steps).toEqual([
      ['prepare', fake.windows[0]], ['load', { url: 'https://example.test/live' }, false], ['render', fake.windows[0], false],
    ]);
    expect(fake.windows[0]!.isDestroyed()).toBe(true);
  });
});
