import type { ProtocolHandlerPort } from './protocol.js';
import type { SidecarLauncherPort } from './sidecar.js';
import type { RenderService } from './render-service.js';
/** Shared lock, window lifecycle and local directory ports composed by the Electron host factory. */
import type { SingleInstanceLockPort } from './single-instance.js';
import type { WindowLifecyclePort } from './window-lifecycle.js';
import type { ShellPort } from './shell.js';

export interface DesktopHostPorts {
  singleInstance: SingleInstanceLockPort;
  windowLifecycle: WindowLifecyclePort;
  protocolHandler?: ProtocolHandlerPort;
  sidecarLauncher?: SidecarLauncherPort;
  renderService?: RenderService;
  shell: ShellPort;
}

export interface DesktopHost {
  readonly backend?: 'electron' | 'tauri';
  readonly ports: DesktopHostPorts;
}
