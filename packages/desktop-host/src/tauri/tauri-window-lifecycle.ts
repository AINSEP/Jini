import { withMainWindowTracking, type WindowCreateOptions, type WindowHandle, type WindowLifecyclePort } from '../window-lifecycle.js';
import type { TauriWindowFactory, TauriWindowLike } from './tauri-surfaces.js';

export interface TauriWindowHandle extends WindowHandle {
  hide(): void;
  close(): void;
}

export type TauriWindowLifecyclePort = WindowLifecyclePort<TauriWindowHandle>;

/** Optional knobs for {@link createTauriWindowLifecyclePort}. */
export interface TauriWindowLifecycleOptions {
  /**
   * Prefix for the labels this port gives its windows (`<prefix>-<n>`, n counting from 1 per port).
   * Tauri requires labels unique per app, so a host that builds more than one port against the
   * same app must give each a distinct prefix. @default 'jini-desktop-host'
   */
  labelPrefix?: string;
}

/** A label sequence owned by one port, so window numbering is per port rather than per process. */
function createWindowLabelSequence({ labelPrefix }: { labelPrefix: string }): () => string {
  let count = 0;
  return () => {
    count += 1;
    return `${labelPrefix}-${count}`;
  };
}

function toWindowHandle(win: TauriWindowLike): TauriWindowHandle {
  return {
    async loadUrl({ url }) {
      await win.navigate({ url });
    },
    show: () => void win.show(),
    hide: () => void win.hide(),
    focus: () => void win.setFocus(),
    close: () => void win.close(),
    isDestroyed: () => win.isClosed(),
    onClosed: ({ listener }) => {
      if (win.onClosed != null) return win.onClosed({ listener });
      // Legacy bindings expose only a cancelable request. Observe confirmed closure instead;
      // a request can be prevented, or its native destruction can complete asynchronously.
      const observeClosed = () => {
        if (win.isClosed()) {
          listener();
          return;
        }
        const timer = setTimeout(observeClosed, 50);
        timer.unref?.();
      };
      observeClosed();
      return undefined;
    },
  };
}

export function createTauriWindowLifecyclePort(
  { createTauriWindow }: { createTauriWindow: TauriWindowFactory },
  { labelPrefix = 'jini-desktop-host' }: TauriWindowLifecycleOptions = {},
): TauriWindowLifecyclePort {
  const nextWindowLabel = createWindowLabelSequence({ labelPrefix });
  return withMainWindowTracking({ createWindowImpl: async (requiredArgs: Pick<WindowCreateOptions, 'url'>, optionalArgs: Omit<WindowCreateOptions, 'url'> = {}) => {
    const options = { ...optionalArgs, ...requiredArgs };
    const win = await createTauriWindow({ label: nextWindowLabel(), url: options.url }, {
      visible: options.show ?? true,
      ...(options.width == null ? {} : { width: options.width }),
      ...(options.height == null ? {} : { height: options.height }),
    });
    const handle = toWindowHandle(win);
    // Redundant with the `url` passed to createTauriWindow above (Tauri's
    // real WebviewWindow constructor loads it immediately) but explicit,
    // so WindowHandle.loadUrl is a real, exercised "URL load" capability
    // matching the Electron adapter's shape rather than a dead method.
    await handle.loadUrl({ url: options.url });
    return handle;
  } });
}
