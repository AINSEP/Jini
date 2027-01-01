import { withMainWindowTracking, type WindowCreateOptions, type WindowHandle, type WindowLifecyclePort } from '../window-lifecycle.js';
import { observed } from '@jini-ai/core/errors/idioms';
import type { ElectronBrowserWindowFactory, ElectronBrowserWindowLike } from './electron-surfaces.js';

function toWindowHandle(win: ReturnType<ElectronBrowserWindowFactory>): WindowHandle {
  return {
    async loadUrl({ url }) {
      await win.loadURL({ url });
    },
    show: () => win.show(),
    hide: () => win.hide(),
    focus: () => win.focus(),
    close: () => win.close(),
    isDestroyed: () => win.isDestroyed(),
    onClosed: ({ listener }) => win.on({ event: 'closed', listener }),
  };
}

export interface ElectronWindowCloseDrain {
  /** Bind Electron BrowserWindow's native close event. */
  bindClose: (args: { window: ElectronBrowserWindowLike; listener: (event: { preventDefault(): void }) => void }) => void;
  /** A rejection keeps the window open and allows the user to retry. */
  drain: (args: { window: WindowHandle }) => Promise<void>;
  confirmClose?: (args: { window: WindowHandle }) => boolean;
  reportError: (args: { error: unknown }) => void;
}

function bindCloseDrain(window: ElectronBrowserWindowLike, handle: WindowHandle, ports: ElectronWindowCloseDrain): void {
  let draining = false;
  let resume = false;

  const finishClose = async () => {
    try {
      await ports.drain({ window: handle });
      // A forced close can destroy the native window while the drain is pending.
      if (window.isDestroyed()) return;
      resume = true;
      window.close();
    } finally {
      // A native beforeunload can veto the resumed close. Allow the next close to drain again.
      resume = false;
      draining = false;
    }
  };

  ports.bindClose({ window, listener: event => {
    // Only the close issued by the completed drain bypasses interception.
    if (resume) return;
    event.preventDefault();
    // Native close can repeat while asynchronous work is still pending.
    if (draining || (ports.confirmClose && ports.confirmClose({ window: handle }) !== true)) return;
    draining = true;
    observed({ promise: finishClose().catch(error => ports.reportError({ error })) });
  } });
}

function bindUnloadPrompt(window: ElectronBrowserWindowLike, confirm: (input: { window: ElectronBrowserWindowLike }) => boolean): void {
  window.webContents.onWillPreventUnload?.({ listener: event => {
    // Electron reverses the usual meaning here. Preventing the veto allows unloading.
    if (confirm({ window }) === true) event.preventDefault();
  } });
}

export function createElectronWindowLifecyclePort({ createBrowserWindow }: { createBrowserWindow: ElectronBrowserWindowFactory }, {
  closeDrain, confirmUnload,
}: {
  closeDrain?: ElectronWindowCloseDrain;
  confirmUnload?: ((required: { window: ElectronBrowserWindowLike }) => boolean) | undefined;
} = {}): WindowLifecyclePort {
  return withMainWindowTracking({ createWindowImpl: async (requiredArgs: Pick<WindowCreateOptions, 'url'>, optionalArgs: Omit<WindowCreateOptions, 'url'> = {}) => {
    const options = { ...optionalArgs, ...requiredArgs };
    const win = createBrowserWindow({}, {
      show: options.show ?? false,
      ...(options.width == null ? {} : { width: options.width }),
      ...(options.height == null ? {} : { height: options.height }),
    });
    const handle = toWindowHandle(win);
    // Register before loading so even native closes during startup are held.
    if (confirmUnload) bindUnloadPrompt(win, confirmUnload);
    if (closeDrain) bindCloseDrain(win, handle, closeDrain);
    await handle.loadUrl({ url: options.url });
    // A successful drain during startup may already have closed the window.
    if (!handle.isDestroyed() && (options.show ?? true)) handle.show();
    return handle;
  } });
}
