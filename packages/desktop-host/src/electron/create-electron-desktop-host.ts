import { createNodeSidecarLauncher } from '../sidecar.js';
import type { DesktopHost, DesktopHostPorts } from '../ports.js';
import { createElectronSingleInstanceLockPort } from './electron-single-instance.js';
import { createElectronWindowLifecyclePort } from './electron-window-lifecycle.js';
import { createElectronShellPort } from './electron-shell.js';
import type { ElectronAppLike, ElectronBrowserWindowFactory, ElectronDialogLike } from './electron-surfaces.js';

export interface ElectronDesktopHostSurfaces {
  app: ElectronAppLike;
  createBrowserWindow: ElectronBrowserWindowFactory;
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
    sidecarLauncher: overrides.sidecarLauncher ?? createNodeSidecarLauncher({}),
    shell: overrides.shell ?? createElectronShellPort({ app: surfaces.app, dialog: surfaces.dialog }),
  };
  return { backend: 'electron', ports };
}
