/** Compose instance, window, sidecar and folder ports behind one native host. */
import type { SingleInstanceLockPort } from './single-instance.js';
import type { WindowLifecyclePort } from './window-lifecycle.js';
import type { SidecarLauncherPort } from './sidecar.js';
import type { ShellPort } from './shell.js';

export interface DesktopHostPorts {
  singleInstance: SingleInstanceLockPort;
  windowLifecycle: WindowLifecyclePort;
  sidecarLauncher: SidecarLauncherPort;
  shell: ShellPort;
}

export interface DesktopHost {
  readonly backend: 'electron' | 'tauri';
  readonly ports: DesktopHostPorts;
}
