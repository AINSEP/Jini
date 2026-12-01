/** Shared lock, window lifecycle and local directory ports composed by the Electron host factory. */
import type { SingleInstanceLockPort } from './single-instance.js';
import type { WindowLifecyclePort } from './window-lifecycle.js';
import type { ShellPort } from './shell.js';

export interface DesktopHostPorts {
  singleInstance: SingleInstanceLockPort;
  windowLifecycle: WindowLifecyclePort;
  shell: ShellPort;
}

export interface DesktopHost {
  readonly ports: DesktopHostPorts;
}
