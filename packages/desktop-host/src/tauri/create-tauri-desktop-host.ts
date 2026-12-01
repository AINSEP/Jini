import type { DesktopHost, DesktopHostPorts } from '../ports.js';
import { createTauriSingleInstanceLockPort } from './tauri-single-instance.js';
import { createTauriWindowLifecyclePort } from './tauri-window-lifecycle.js';
import { createTauriShellPort } from './tauri-shell.js';
import type { TauriDialogApi, TauriFsApi, TauriSingleInstanceApi, TauriWindowFactory } from './tauri-surfaces.js';

export interface TauriDesktopHostSurfaces {
  singleInstance: TauriSingleInstanceApi;
  createWindow: TauriWindowFactory;
  /** Backs `ShellPort.dirExists` (2026-07-22 addition — see `shell.ts`'s module doc). */
  fs: TauriFsApi;
  /** Backs `ShellPort.openFolderDialog` (2026-07-22 addition — see `shell.ts`'s module doc). */
  dialog: TauriDialogApi;
}

/** Assemble the shared lock, window lifecycle and local directory ports. */
export function createTauriDesktopHost(
  surfaces: TauriDesktopHostSurfaces,
  overrides: Partial<DesktopHostPorts> = {},
): DesktopHost {
  const ports: DesktopHostPorts = {
    singleInstance: overrides.singleInstance ?? createTauriSingleInstanceLockPort({ api: surfaces.singleInstance }),
    windowLifecycle: overrides.windowLifecycle ?? createTauriWindowLifecyclePort({ createTauriWindow: surfaces.createWindow }),
    shell: overrides.shell ?? createTauriShellPort({ fs: surfaces.fs, dialog: surfaces.dialog }),
  };
  return { ports };
}
