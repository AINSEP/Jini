import type { DesktopHost, DesktopHostPorts } from '../ports.js';
import { createTauriSingleInstanceLockPort } from './tauri-single-instance.js';
import { createTauriWindowLifecyclePort } from './tauri-window-lifecycle.js';
import { createTauriSidecarLauncher } from './tauri-sidecar.js';
import { createTauriShellPort } from './tauri-shell.js';
import type { TauriDialogApi, TauriFsApi, TauriSidecarCommandApi, TauriSingleInstanceApi, TauriWindowFactory } from './tauri-surfaces.js';

export interface TauriDesktopHostSurfaces {
  singleInstance: TauriSingleInstanceApi;
  createWindow: TauriWindowFactory;
  sidecarCommands: TauriSidecarCommandApi;
  /** Backs `ShellPort.dirExists` (2026-07-22 addition — see `shell.ts`'s module doc). */
  fs: TauriFsApi;
  /** Backs `ShellPort.openFolderDialog` (2026-07-22 addition — see `shell.ts`'s module doc). */
  dialog: TauriDialogApi;
}

/** Compose native instance, window, sidecar and folder ports. */
export function createTauriDesktopHost(
  surfaces: TauriDesktopHostSurfaces,
  overrides: Partial<DesktopHostPorts> = {},
): DesktopHost {
  const ports: DesktopHostPorts = {
    singleInstance: overrides.singleInstance ?? createTauriSingleInstanceLockPort({ api: surfaces.singleInstance }),
    windowLifecycle: overrides.windowLifecycle ?? createTauriWindowLifecyclePort({ createTauriWindow: surfaces.createWindow }),
    sidecarLauncher: overrides.sidecarLauncher ?? createTauriSidecarLauncher({ api: surfaces.sidecarCommands }),
    shell: overrides.shell ?? createTauriShellPort({ fs: surfaces.fs, dialog: surfaces.dialog }),
  };
  return { backend: 'tauri', ports };
}
