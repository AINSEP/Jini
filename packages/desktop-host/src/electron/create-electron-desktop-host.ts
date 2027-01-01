import { createNodeSidecarLauncher } from '../sidecar.js';
import { createStorageFlush } from '../shutdown/storage-flush.js';
import { createCloseQuitWaits, type ShutdownWaitError, type WaitableWindow } from '../shutdown/close-quit-waits.js';
import type { DesktopHost, DesktopHostPorts } from '../ports.js';
import { createElectronSingleInstanceLockPort } from './electron-single-instance.js';
import { createElectronWindowLifecyclePort } from './electron-window-lifecycle.js';
import { createElectronProtocolHandlerPort } from './electron-protocol.js';
import { createElectronRenderService } from './electron-render-service.js';
import type { ElectronUrlCapturePoolPort } from './electron-url-capture.js';
import { startElectronLocalCrashCapture } from './local-crash-capture.js';
import { recordElectronProcessCrashes, type ElectronProcessCrashOptions } from './process-crashes.js';
import { createElectronShellPort } from './electron-shell.js';
import type { ElectronAppLike, ElectronBrowserWindowFactory, ElectronBrowserWindowLike, ElectronDialogLike, ElectronProtocolLike, ElectronShellLike } from './electron-surfaces.js';

export interface ElectronDesktopHostSurfaces {
  app: ElectronAppLike;
  createBrowserWindow: ElectronBrowserWindowFactory;
  /** One pool created at host startup, shared with all native render services in the process. */
  capturePool: ElectronUrlCapturePoolPort;
  protocol: ElectronProtocolLike;
  shell: ElectronShellLike;
  /** Backs `ShellPort.openFolderDialog` (2026-07-22 addition — see `shell.ts`'s module doc). */
  dialog: ElectronDialogLike;
}

/** Waits the host may add to closing and quitting. Without them both stay immediate. */
export interface ElectronShutdownWaitOptions {
  /** Synchronous native prompts return true to leave. Quit confirms once for all windows. */
  confirmClose?: (required: { window: ElectronBrowserWindowLike }) => boolean;
  confirmQuit?: () => boolean;
  confirmUnload?: (required: { window: ElectronBrowserWindowLike }) => boolean;
  /**
   * Save one app window before it closes. Only windows from `ports.windowLifecycle` are held. An
   * update install closes windows without it, so save before asking the updater to install.
   */
  beforeClose?: ((required: { window: ElectronBrowserWindowLike }) => Promise<void>) | undefined;
  /** Stop services and finish writes before the process exits, after every `beforeClose`. */
  beforeQuit?: (() => Promise<void>) | undefined;
  /** Default 10 s. */
  beforeCloseDeadlineMs?: number | undefined;
  /** Default 15 s. */
  beforeQuitDeadlineMs?: number | undefined;
  /** Told of a hook that failed or overran; the close or quit has proceeded. */
  onShutdownError?: ((required: { error: ShutdownWaitError }) => void) | undefined;
}

function toWaitable(window: ElectronBrowserWindowLike): WaitableWindow {
  if (!window.onClose) throw new TypeError('createElectronDesktopHost: beforeClose needs createBrowserWindow to return windows with onClose.');
  return {
    onClose: (required) => window.onClose!(required),
    onClosed: ({ listener }) => window.on({ event: 'closed', listener }),
    onCrashed: (required) => window.webContents.onRenderProcessGone?.(required),
    isDestroyed: () => window.isDestroyed(),
    isCrashed: () => window.webContents.isCrashed?.() ?? false,
    close: () => window.close(),
  };
}

function hasShutdownHooks(options: ElectronShutdownWaitOptions): boolean {
  return Boolean(options.beforeClose || options.beforeQuit || options.confirmClose || options.confirmQuit);
}

/** The factory for app windows: the given one, with closes and quits held for the supplied hooks. */
function bindShutdownWaits(
  { app, createBrowserWindow }: { app: ElectronAppLike; createBrowserWindow: ElectronBrowserWindowFactory },
  options: ElectronShutdownWaitOptions,
): ElectronBrowserWindowFactory {
  const { beforeClose, beforeQuit, confirmClose, confirmQuit } = options;
  const watchWindows = Boolean(beforeClose || confirmClose);
  if (!hasShutdownHooks(options)) return createBrowserWindow;
  if (!app.onBeforeQuit) throw new TypeError('createElectronDesktopHost: beforeClose and beforeQuit need app.onBeforeQuit.');
  if (watchWindows && !app.onBeforeQuitForUpdate) {
    throw new TypeError('createElectronDesktopHost: beforeClose needs app.onBeforeQuitForUpdate, or it would abort an update install.');
  }
  const natives = new WeakMap<WaitableWindow, ElectronBrowserWindowLike>();
  const waits = createCloseQuitWaits({ quit: () => app.quit() }, {
    confirmQuit,
    confirmClose: confirmClose && (({ window }) => confirmClose({ window: natives.get(window)! })),
    beforeClose: beforeClose && (({ window }) => beforeClose({ window: natives.get(window)! })),
    beforeQuit,
    beforeCloseDeadlineMs: options.beforeCloseDeadlineMs,
    beforeQuitDeadlineMs: options.beforeQuitDeadlineMs,
    reportError: options.onShutdownError,
  });
  app.onBeforeQuit({ listener: (event) => waits.onBeforeQuit({ event }) });
  app.onBeforeQuitForUpdate?.({ listener: () => waits.onUpdateInstalling() });
  if (!watchWindows) return createBrowserWindow;
  return (required, windowOptions) => {
    const window = createBrowserWindow(required, windowOptions);
    const waitable = toWaitable(window);
    natives.set(waitable, window);
    waits.watch({ window: waitable });
    return window;
  };
}

/** `bindShutdownWaits` for the host's own window port; a replaced one never uses this factory. */
function bindAppWindowWaits(
  required: Parameters<typeof bindShutdownWaits>[0],
  overrides: Pick<Partial<DesktopHostPorts>, 'windowLifecycle'> & ElectronShutdownWaitOptions,
): ElectronBrowserWindowFactory {
  if ((overrides.beforeClose || overrides.confirmClose || overrides.confirmUnload) && overrides.windowLifecycle) {
    throw new TypeError('createElectronDesktopHost: beforeClose cannot reach a replaced windowLifecycle port.');
  }
  return bindShutdownWaits(required, overrides);
}

export function createElectronDesktopHost(
  surfaces: ElectronDesktopHostSurfaces,
  overrides: Partial<DesktopHostPorts> & ElectronShutdownWaitOptions & {
    proxyTransport?: Parameters<typeof createElectronProtocolHandlerPort>[1];
    captureObservation?: Parameters<typeof createElectronRenderService>[1];
    /** Primary instance only. Supply a crash reporter backed by the local observability store. */
    localCrashCapture?: Parameters<typeof startElectronLocalCrashCapture>[0];
    processCrashes?: ElectronProcessCrashOptions;
  } = {},
): DesktopHost {
  if (overrides.localCrashCapture) startElectronLocalCrashCapture(overrides.localCrashCapture);
  const storage = createStorageFlush();
  const createBrowserWindow: ElectronBrowserWindowFactory = (required, options) => {
    const window = surfaces.createBrowserWindow(required, options);
    storage.add({ session: window.webContents.session });
    return window;
  };
  const createAppWindow = bindAppWindowWaits({ app: surfaces.app, createBrowserWindow }, overrides);
  const ports: DesktopHostPorts = {
    singleInstance: overrides.singleInstance ?? createElectronSingleInstanceLockPort({ app: surfaces.app }),
    windowLifecycle: overrides.windowLifecycle ?? createElectronWindowLifecyclePort({ createBrowserWindow: createAppWindow }, { confirmUnload: overrides.confirmUnload }),
    protocolHandler: overrides.protocolHandler ?? createElectronProtocolHandlerPort({ electronProtocol: surfaces.protocol }, overrides.proxyTransport),
    sidecarLauncher: overrides.sidecarLauncher ?? createNodeSidecarLauncher({}),
    renderService: overrides.renderService ?? createElectronRenderService({ createBrowserWindow, capturePool: surfaces.capturePool }, overrides.captureObservation),
    shell: overrides.shell ?? createElectronShellPort({ shell: surfaces.shell, app: surfaces.app, dialog: surfaces.dialog }),
  };
  const unbindCrashes = recordElectronProcessCrashes(overrides.processCrashes);
  surfaces.app.onWillQuit?.({ listener: () => { unbindCrashes(); storage.flush(); } });
  return { backend: 'electron', ports };
}
