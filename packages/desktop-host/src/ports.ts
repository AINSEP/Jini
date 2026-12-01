/** Desktop shell ports composed by the Electron host factory. */
import type { SingleInstanceLockPort } from './single-instance.js';
import type { WindowLifecyclePort } from './window-lifecycle.js';
import type { ProtocolHandlerPort } from './protocol.js';
import type { RenderService } from './render-service.js';
import type { ShellPort } from './shell.js';

export interface DesktopHostPorts {
  singleInstance: SingleInstanceLockPort;
  windowLifecycle: WindowLifecyclePort;
  protocolHandler: ProtocolHandlerPort;
  renderService: RenderService;
  shell: ShellPort;
}

export interface DesktopHost {
  readonly backend: 'electron';
  readonly ports: DesktopHostPorts;
}
