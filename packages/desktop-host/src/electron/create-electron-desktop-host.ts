import { createElectronProtocolHandlerPort } from './electron-protocol.js';
import { createElectronRenderService } from './electron-render-service.js';
import type { ElectronUrlCapturePoolPort } from './electron-url-capture.js';
import type { ElectronProtocolLike, ElectronShellLike } from './electron-surfaces.js';
import type { DesktopHost, DesktopHostPorts } from '../ports.js';
import { createElectronSingleInstanceLockPort } from './electron-single-instance.js';
import { createElectronWindowLifecyclePort } from './electron-window-lifecycle.js';
import { createElectronShellPort } from './electron-shell.js';
import type { ElectronAppLike, ElectronBrowserWindowFactory, ElectronDialogLike } from './electron-surfaces.js';

export interface ElectronDesktopHostSurfaces {
  app: ElectronAppLike;
  createBrowserWindow: ElectronBrowserWindowFactory;
  /** One pool created at host startup, shared with all native render services in the process. */
  capturePool?: ElectronUrlCapturePoolPort;
  protocol?: ElectronProtocolLike;
  shell?: ElectronShellLike;
  /** Backs `ShellPort.openFolderDialog` (2026-07-22 addition — see `shell.ts`'s module doc). */
  dialog: ElectronDialogLike;
}

export function createElectronDesktopHost(
  surfaces: ElectronDesktopHostSurfaces,
  overrides: Partial<DesktopHostPorts> = {},
): DesktopHost {
  const ports: DesktopHostPorts = {
    singleInstance: overrides.singleInstance ?? createElectronSingleInstanceLockPort({ app: surfaces.app }),
    windowLifecycle: overrides.windowLifecycle ?? createElectronWindowLifecyclePort({ createBrowserWindow: surfaces.createBrowserWindow }),
    ...(overrides.protocolHandler ? { protocolHandler: overrides.protocolHandler } : surfaces.protocol ? { protocolHandler: createElectronProtocolHandlerPort({ electronProtocol: surfaces.protocol }) } : {}),
    ...(overrides.sidecarLauncher ? { sidecarLauncher: overrides.sidecarLauncher } : {}),
    ...(overrides.renderService ? { renderService: overrides.renderService } : surfaces.capturePool ? { renderService: createElectronRenderService({ createBrowserWindow: surfaces.createBrowserWindow, capturePool: surfaces.capturePool }) } : {}),
    shell: overrides.shell ?? createElectronShellPort({ ...(surfaces.shell ? { shell: surfaces.shell } : {}), app: surfaces.app, dialog: surfaces.dialog }),
  };
  return { ports };
}
