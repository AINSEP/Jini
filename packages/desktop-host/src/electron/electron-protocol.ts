import { handleProtocolProxyRequest, schemeEntryUrl, type ProtocolHandlerPort, type ProtocolSchemeRegistration } from '../protocol.js';
import type { ElectronProtocolLike } from './electron-surfaces.js';

export function createElectronProtocolHandlerPort(
  { electronProtocol }: { electronProtocol: ElectronProtocolLike },
  { fetch, trackFetch }: { fetch?: typeof globalThis.fetch; trackFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch } = {},
): ProtocolHandlerPort {
  const nativeFetch = trackFetch?.(fetch ?? ((input, init) => globalThis.fetch(input, init))) ?? fetch;
  return {
    registerSchemeProxy({ scheme, targetBaseUrl }: { scheme: string; targetBaseUrl: string }): ProtocolSchemeRegistration {
      electronProtocol.registerSchemesAsPrivileged({ schemes: [
        { scheme, privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true, stream: true } },
      ] });
      // Instrument the transport, while the earlier proxy boundary still owns the incident envelope.
      electronProtocol.handle({ scheme, handler: async ({ request }) => handleProtocolProxyRequest(
        { request, targetBaseUrl }, nativeFetch === undefined ? {} : { nativeFetch },
      ) });
      return { scheme, entryUrl: schemeEntryUrl({ scheme }) };
    },
  };
}
