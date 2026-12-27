import { observed, orFallback } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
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
  reporter?: Pick<ErrorReporter, "record"> | undefined;
}

/** A label sequence owned by one port, so window numbering is per port rather than per process. */
function createWindowLabelSequence({ labelPrefix }: { labelPrefix: string }): () => string {
  let count = 0;
  return () => {
    count += 1;
    return `${labelPrefix}-${count}`;
  };
}

function toWindowHandle({ win }: { win: TauriWindowLike }, { reporter }: Pick<TauriWindowLifecycleOptions, 'reporter'> = {}): TauriWindowHandle {
  function command({ work, step }: { work: () => unknown; step: string }): void {
    if (win.isClosed()) return;
    observed({ promise: orFallback({ work, fallback: undefined, step }, {
      observe: ({ error }) => {
        // Destruction can race the native command's promise.
        if (!win.isClosed()) recordFailureReference({ error, step, operation: 'desktop.window.command' }, { reporter });
      },
    }) });
  }
  return {
    async loadUrl({ url }) {
      await win.navigate({ url });
    },
    show: () => command({ work: () => win.show(), step: 'Show window' }),
    hide: () => command({ work: () => win.hide(), step: 'Hide window' }),
    focus: () => command({ work: () => win.setFocus(), step: 'Focus window' }),
    close: () => command({ work: () => win.close(), step: 'Close window' }),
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
  { labelPrefix = 'jini-desktop-host', reporter }: TauriWindowLifecycleOptions = {},
): TauriWindowLifecyclePort {
  const nextWindowLabel = createWindowLabelSequence({ labelPrefix });
  return withMainWindowTracking({ createWindowImpl: async (requiredArgs: Pick<WindowCreateOptions, 'url'>, optionalArgs: Omit<WindowCreateOptions, 'url'> = {}) => {
    const options = { ...optionalArgs, ...requiredArgs };
    const win = await createTauriWindow({ label: nextWindowLabel(), url: options.url }, {
      visible: options.show ?? true,
      ...(options.width == null ? {} : { width: options.width }),
      ...(options.height == null ? {} : { height: options.height }),
    });
    const handle = toWindowHandle({ win }, { reporter });
    // Redundant with the `url` passed to createTauriWindow above (Tauri's
    // real WebviewWindow constructor loads it immediately) but explicit,
    // so WindowHandle.loadUrl is a real, exercised "URL load" capability
    // matching the Electron adapter's shape rather than a dead method.
    try {
      await handle.loadUrl({ url: options.url });
    } catch (error) {
      handle.close();
      throw error;
    }
    return handle;
  } });
}
