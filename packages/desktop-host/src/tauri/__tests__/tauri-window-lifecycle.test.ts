import { describe, expect, it, vi } from 'vitest';
import { createTauriWindowLifecyclePort } from '../tauri-window-lifecycle.js';
import { createFakeTauriWindowFactory } from '../testing.js';

describe('createTauriWindowLifecyclePort', () => {
  it('creates a window, loads the url via navigate, and tracks it as the main window', async () => {
    const { factory, windows } = createFakeTauriWindowFactory({});
    const port = createTauriWindowLifecyclePort({ createTauriWindow: factory });
    const handle = await port.createWindow({ url: 'https://example.test/' });
    expect(port.getMainWindow()).toBe(handle);
    const win = windows[0] as unknown as { navigatedTo: string[] };
    expect(win.navigatedTo).toEqual(['https://example.test/']);
  });

  it('clears the main window after close', async () => {
    const { factory } = createFakeTauriWindowFactory({});
    const port = createTauriWindowLifecyclePort({ createTauriWindow: factory });
    const handle = await port.createWindow({ url: 'https://example.test/' });
    handle.close();
    await Promise.resolve();
    expect(port.getMainWindow()).toBeNull();
  });

  it('numbers window labels per port, under an optional prefix', async () => {
    const { factory } = createFakeTauriWindowFactory({});
    const labels: string[] = [];
    const spyFactory: typeof factory = (requiredArgs, options = {}) => {
      labels.push(requiredArgs.label);
      return factory(requiredArgs, options);
    };
    const first = createTauriWindowLifecyclePort({ createTauriWindow: spyFactory });
    const second = createTauriWindowLifecyclePort({ createTauriWindow: spyFactory }, { labelPrefix: 'secondary' });
    await first.createWindow({ url: 'https://example.test/' });
    await first.createWindow({ url: 'https://example.test/' });
    await second.createWindow({ url: 'https://example.test/' });
    expect(labels).toEqual(['jini-desktop-host-1', 'jini-desktop-host-2', 'secondary-1']);
  });

  it('passes explicit width/height through to the Tauri window factory', async () => {
    const { factory } = createFakeTauriWindowFactory({});
    let capturedOptions: Parameters<typeof factory>[1] | undefined;
    const spyFactory: typeof factory = (requiredArgs, options = {}) => {
      capturedOptions = options;
      return factory(requiredArgs, options);
    };
    const port = createTauriWindowLifecyclePort({ createTauriWindow: spyFactory });
    await port.createWindow({ url: 'https://example.test/' }, { width: 800, height: 600 });
    expect(capturedOptions?.width).toBe(800);
    expect(capturedOptions?.height).toBe(600);
  });

  it('omits width/height from the factory options when not given', async () => {
    const { factory } = createFakeTauriWindowFactory({});
    let capturedOptions: Parameters<typeof factory>[1] | undefined;
    const spyFactory: typeof factory = (requiredArgs, options = {}) => {
      capturedOptions = options;
      return factory(requiredArgs, options);
    };
    const port = createTauriWindowLifecyclePort({ createTauriWindow: spyFactory });
    await port.createWindow({ url: 'https://example.test/' });
    expect(capturedOptions).not.toHaveProperty('width');
    expect(capturedOptions).not.toHaveProperty('height');
  });

});

it('tracks native visibility and focus and reports one rejected live command', async () => {
  let visible = false;
  let focusCount = 0;
  const error = new Error('native focus fault');
  const record = vi.fn(() => ({ errorId: 'ERR-0001-0002-0003-0004' }));
  const { factory } = createFakeTauriWindowFactory({});
  const port = createTauriWindowLifecyclePort({ createTauriWindow: async (args, options) => ({
    ...await factory(args, options),
    show: async () => { visible = true; },
    hide: async () => { visible = false; },
    setFocus: async () => { if (++focusCount === 2) throw error; },
  }) }, { reporter: { record } });
  const handle = await port.createWindow({ url: 'https://example.test/' }, { show: false });
  expect(visible).toBe(false);
  handle.show();
  expect(visible).toBe(true);
  handle.hide();
  expect(visible).toBe(false);
  handle.focus();
  expect(focusCount).toBe(1);
  handle.focus();
  await Promise.resolve();
  expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error, step: 'Focus window' }));
});
