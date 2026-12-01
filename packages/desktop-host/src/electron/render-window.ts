/** Native URL capture window lifetime; the caller installs navigation and network policy. */
import { RenderServiceError, withRenderTimeout, type RenderOptions } from '../render-service.js';
import type { ElectronBrowserWindowFactory, ElectronBrowserWindowLike } from './electron-surfaces.js';

function createHiddenWindow({ createBrowserWindow, options }: {
  createBrowserWindow: ElectronBrowserWindowFactory;
  options: RenderOptions;
}, _options = {}): ElectronBrowserWindowLike {
  return createBrowserWindow({}, {
    show: false,
    width: options.viewport?.width ?? 1024,
    height: options.viewport?.height ?? 768,
    webPreferences: { javascript: true },
  });
}

/** Allocate, load and consume one hidden window, always destroying it on failure or deadline.
 * @throws RenderServiceError on abort/timeout; native failures propagate to the adapter edge.
 * @complexity O(1) lifecycle work, apart from the injected renderer operation.
 */
export async function withRenderWindow<T>(
  { createBrowserWindow, url, options, prepare, run }: {
    createBrowserWindow: ElectronBrowserWindowFactory;
    url: string; options: RenderOptions;
    prepare?: (win: ElectronBrowserWindowLike) => Promise<void>;
    run: (win: ElectronBrowserWindowLike) => Promise<T>;
  }, _options = {},
): Promise<T> {
  if (options.signal?.aborted) throw new RenderServiceError({ code: 'aborted', message: 'render aborted before starting' });
  const win = createHiddenWindow({ createBrowserWindow, options });
  try {
    const task = (async () => {
      await prepare?.(win);
      if (options.signal?.aborted || win.isDestroyed()) throw new RenderServiceError({ code: 'aborted', message: 'render aborted during preparation' });
      await win.loadURL({ url });
      return await run(win);
    })();
    return await withRenderTimeout({ promise: task }, { timeoutMs: options.timeoutMs, signal: options.signal });
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
