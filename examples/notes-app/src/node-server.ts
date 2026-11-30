/**
 * @file Plain Node listener for the Notes host. Request conversion, route matching, cancellation
 * and response streaming come from Jini's shared bridge; this app only opens and closes its socket.
 * A Jini route still takes the generic `Server` contract, never a concrete server.
 */
import { createServer, type Server as HttpServer } from 'node:http';
import type { Server } from '@jini-ai/core/contracts/server';
import { createNodeDispatcher, type NodeUnmatchedHook } from '@jini-ai/http-kit/node-bridge';

// Keep the example's public helper name while using the same matcher as every shared dispatcher.
export { matchServerPath } from '@jini-ai/core/contracts/server';
export type UnmatchedHook = NodeUnmatchedHook;

export interface NodeServer extends Server {
  listen(required: { port: number; host?: string }): Promise<{ port: number }>;
  close(): Promise<void>;
}

export interface NodeServerOptions {
  /** Called only when no route matches the path (never for a matched path with another method). */
  readonly onUnmatched?: UnmatchedHook;
  /** Receives handler/hook failures. Without a sink, the shared bridge logs redacted details. */
  readonly reportError?: (required: { error: unknown }) => void;
}

function listen({ server, port, host }: { server: HttpServer; port: number; host: string }): Promise<{ port: number }> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = server.address();
      resolve({ port: typeof address === 'object' && address ? address.port : port });
    });
  });
}

export function createNodeServer(_required: Record<string, never> = {}, options: NodeServerOptions = {}): NodeServer {
  const { onUnmatched, reportError } = options;
  const dispatcher = createNodeDispatcher({}, {
    ...(onUnmatched ? { onUnmatched } : {}),
    ...(reportError ? { onUnhandledError: ({ error }: { error: unknown }) => reportError({ error }) } : {}),
  });
  let http: HttpServer | undefined;
  return {
    route: (route) => dispatcher.server.route(route),
    listen({ port, host = '127.0.0.1' }) {
      const server = createServer((incoming, out) => { void dispatcher.handle({ incoming, out }); });
      http = server;
      return listen({ server, port, host });
    },
    close() {
      const server = http;
      if (!server) return Promise.resolve();
      return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}
