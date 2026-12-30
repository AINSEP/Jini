/** @file A real loopback listener behind the host's bridge app port, for tests that call its routes. */
import { createServer, type Server } from 'node:http';
import { createLocalSameOriginPolicy } from '@jini-ai/core/contracts/server';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import type { AssistantBridgeAppPort } from '../ports.js';

function bind(listener: Server, host: '127.0.0.1', port: 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => { reject(error); };
    listener.once('error', onError);
    listener.listen(port, host, () => {
      listener.off('error', onError);
      const address = listener.address();
      if (address && typeof address === 'object') resolve(address.port);
      else reject(new Error('missing loopback address'));
    });
  });
}

export function nodeApp(): AssistantBridgeAppPort {
  return {
    prepare: ({ reporter, authenticate }) => {
      const dispatcher = createNodeDispatcher({}, { reporter, expressCompatible: true });
      let boundPort = 0;
      const routeHost = fakeDaemonRouteHost({}, { originPolicy: createLocalSameOriginPolicy({
        port: () => boundPort, env: {},
        config: { allowedOriginsEnvVar: 'ALLOW_ORIGINS', bindHostEnvVar: 'BIND_HOST', webPortEnvVar: 'WEB_PORT' },
      }) });
      const listener = createServer((incoming, out) => {
        const decision = authenticate({ authorization: incoming.headers.authorization });
        if (decision.allowed) {
          void dispatcher.handle({ incoming, out }, { origin: `http://127.0.0.1:${boundPort}` });
          return;
        }
        out.writeHead(decision.status, { 'content-type': 'application/json' });
        out.end(JSON.stringify({ error: decision.error }));
      });
      return {
        routeHost,
        mount: ({ routes }) => { for (const route of routes) dispatcher.server.route(route); },
        listen: async ({ host, port }) => {
          boundPort = await bind(listener, host, port);
          return {
            url: `http://${host}:${boundPort}`,
            close: () => new Promise<void>((resolve, reject) => {
              listener.close(error => error ? reject(error) : resolve());
              listener.closeAllConnections();
            }),
          };
        },
      };
    },
  };
}
