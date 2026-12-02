import type { ElectronProtocolLike } from '../electron-surfaces.js';

export function createFakeElectronProtocol(_requiredArgs: Record<string, never>): ElectronProtocolLike & { handlers: Map<string, (args: { request: Request }) => Promise<Response>> } {
  const handlers = new Map<string, (args: { request: Request }) => Promise<Response>>();
  return {
    handlers,
    registerSchemesAsPrivileged() {},
    handle({ scheme, handler }) {
      handlers.set(scheme, handler);
    },
  };
}
