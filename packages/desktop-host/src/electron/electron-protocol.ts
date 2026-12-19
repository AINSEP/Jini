import { handleProtocolProxyRequest, schemeEntryUrl, type ProtocolSchemeInput } from '../protocol.js';
import type { ElectronProtocolLike, ElectronProtocolPrivileges } from './electron-surfaces.js';

export function createElectronProtocolHandlerPort(
  { electronProtocol }: { electronProtocol: ElectronProtocolLike },
  { fetch, trackFetch }: { fetch?: typeof globalThis.fetch; trackFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch } = {},
) {
  const nativeFetch = trackFetch?.(fetch ?? globalThis.fetch) ?? fetch;
  const registerPrivileges = ({ scheme, privileges = {
    standard: true, secure: true, corsEnabled: true, supportFetchAPI: true, stream: true,
  } }: { scheme: string; privileges?: ElectronProtocolPrivileges }) => {
    electronProtocol.registerSchemesAsPrivileged({ schemes: [{ scheme, privileges }] });
  };

  const installHandler = ({ scheme, targetBaseUrl, authority, policy }: ProtocolSchemeInput) => {
    const proxyPolicy = authority === undefined ? policy : { ...policy, origin: { scheme, authority } };
    // Instrument the transport, while the earlier proxy boundary still owns the incident envelope.
    electronProtocol.handle({ scheme, handler: async ({ request }) => handleProtocolProxyRequest(
      { request, targetBaseUrl }, {
        ...(nativeFetch !== undefined && { nativeFetch }),
        ...(proxyPolicy !== undefined && { policy: proxyPolicy }),
      },
    ) });
    return { scheme, entryUrl: schemeEntryUrl({ scheme, ...(authority !== undefined && { authority }) }) };
  };

  return {
    // Electron requires these to run on opposite sides of app readiness.
    registerPrivileges,
    installHandler,
    registerSchemeProxy({ privileges, ...input }: ProtocolSchemeInput & { privileges?: ElectronProtocolPrivileges }) {
      registerPrivileges({ scheme: input.scheme, ...(privileges !== undefined && { privileges }) });
      return installHandler(input);
    },
  };
}
