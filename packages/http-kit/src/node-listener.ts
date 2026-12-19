import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { isLoopbackHostname } from '@jini-ai/core/net';
import { jsonResponse } from '@jini-ai/core/contracts/server';
import { createCompatApiErrorResponse } from './compat.js';
import { sendWebResponse } from './node-response.js';
import { bindNodeResponseLifetime } from './node-response-lifetime.js';

export interface NodeListenerLimits {
  readonly maxHeaderSize?: number;
  readonly requestTimeout?: number;
  readonly headersTimeout?: number;
  readonly maxConnections?: number;
  readonly maxHeadersCount?: number;
  readonly maxInFlight?: number;
  readonly shutdownTimeoutMs?: number;
}

export interface NodeListener {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** The bound loopback origin, including the assigned port, or null while not listening. */
  origin(): string | null;
}

interface NodeListenerOptions {
  readonly host?: string;
  readonly port: number;
  readonly dispatcher: {
    handle(required: { incoming: IncomingMessage; out: ServerResponse }, optional: { signal: AbortSignal }): Promise<void>;
  };
  readonly limits?: NodeListenerLimits;
}

function listen({ server, host, port }: { server: Server; host: string; port: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListen);
      reject(error);
    };
    const onListen = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListen);
    server.listen({ host, port });
  });
}

function closeListener({ server, shutdownTimeoutMs }: { server: Server; shutdownTimeoutMs: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => server.closeAllConnections(), shutdownTimeoutMs);
    deadline.unref();
    // Stop accepting sockets before closing idle ones so no new idle connection slips in.
    server.close((error) => {
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve();
    });
    server.closeIdleConnections();
  });
}

function addressOrigin(server: Server): string | null {
  const address = server.address();
  if (!address || typeof address === 'string') return null;
  const authority = address.family === 'IPv6' ? `[${address.address}]` : address.address;
  return `http://${authority}:${address.port}`;
}

function bindHost(host: string): string {
  if (!isLoopbackHostname({ hostname: host })) throw new RangeError('The Node listener must bind to a loopback host.');
  const name = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // Resolve localhost ourselves so a machine's name service cannot widen the bind.
  return name === 'localhost' ? '127.0.0.1' : name;
}

function listenerLifecycle({ server, host, port, shutdownTimeoutMs }: {
  server: Server; host: string; port: number; shutdownTimeoutMs: number;
}): NodeListener & { isStopping(): boolean } {
  let starting: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  function start(): Promise<void> {
    if (stopping) return stopping.then(start);
    if (starting) return starting;
    if (server.listening) return Promise.resolve();
    starting = listen({ server, host, port }).finally(() => { starting = undefined; });
    return starting;
  }
  return {
    origin: () => addressOrigin(server),
    isStopping: () => stopping !== undefined,
    start,
    stop() {
      if (stopping) return stopping;
      if (!starting && !server.listening) return Promise.resolve();
      stopping = Promise.resolve(starting).then(
        () => closeListener({ server, shutdownTimeoutMs }),
        () => undefined, // A failed bind left no listener to close.
      ).finally(() => { stopping = undefined; });
      return stopping;
    },
  };
}

function refuseOverload({ incoming, out }: { incoming: IncomingMessage; out: ServerResponse }): Promise<void> {
  const body = createCompatApiErrorResponse(
    { code: 'SERVICE_UNAVAILABLE', message: 'The listener is busy. Retry in one second.' }, { retryable: true },
  );
  const response = jsonResponse({ status: 503, body }, { headers: { 'retry-after': '1' } });
  return sendWebResponse({ response, res: out }, { defaultHeaders: true, closeOnError: true, headOnly: incoming.method === 'HEAD' });
}

function refuseExcessHeaders({ incoming, out }: { incoming: IncomingMessage; out: ServerResponse }): Promise<void> {
  const body = createCompatApiErrorResponse({
    code: 'REQUEST_HEADER_FIELDS_TOO_LARGE', message: 'The request contains too many header fields.',
  });
  const response = jsonResponse({ status: 431, body });
  return sendWebResponse({ response, res: out }, { defaultHeaders: true, closeOnError: true, headOnly: incoming.method === 'HEAD' });
}

type ListenerDispatcher = NodeListenerOptions['dispatcher'];

async function runAdmittedRequest(
  { incoming, out, dispatcher, release, responseSettled }: {
    incoming: IncomingMessage; out: ServerResponse; dispatcher: ListenerDispatcher;
    release: () => void; responseSettled: () => void;
  },
): Promise<void> {
  // The handler can outlive its socket, or return before a handed-off stream ends.
  let pending = 2;
  const settle = (): void => { if (--pending === 0) release(); };
  const { signal } = bindNodeResponseLifetime({ out }, { onDone: () => {
    settle();
    responseSettled();
  } });
  try {
    await dispatcher.handle({ incoming, out }, { signal });
  } finally {
    settle();
  }
}

function resolvedListenerLimits({
  maxHeaderSize = 16 * 1024, requestTimeout = 15_000, headersTimeout = 5_000,
  maxConnections = 128, maxHeadersCount = 100, maxInFlight = 64, shutdownTimeoutMs = 5_000,
}: NodeListenerLimits): Required<NodeListenerLimits> {
  return { maxHeaderSize, requestTimeout, headersTimeout, maxConnections, maxHeadersCount, maxInFlight, shutdownTimeoutMs };
}

/** Owns a loopback Node HTTP listener and lets in-flight responses drain before forced shutdown. */
export function createNodeListener(
  { host = '127.0.0.1', port, dispatcher, limits = {} }: NodeListenerOptions,
  _optional: Record<string, never> = {},
): NodeListener {
  const {
    maxHeaderSize, requestTimeout, headersTimeout, maxConnections, maxHeadersCount, maxInFlight, shutdownTimeoutMs,
  } = resolvedListenerLimits(limits);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new RangeError('Listener port must be an integer from 0 to 65535.');
  const server = createServer({
    maxHeaderSize, requestTimeout, headersTimeout,
    // Node checks these timeouts periodically, so its 30 s default check would miss both limits.
    connectionsCheckingInterval: 1_000,
  });
  server.maxConnections = maxConnections;
  // Keep Node's byte limit, but don't let its count limit hide fields from admission or duplicate checks.
  server.maxHeadersCount = 0;
  const lifecycle = listenerLifecycle({ server, host: bindHost(host), port, shutdownTimeoutMs });
  let inFlight = 0;
  const release = (): void => { inFlight -= 1; };
  const responseSettled = (): void => {
    // A keep-alive socket can become idle after the first shutdown sweep.
    if (lifecycle.isStopping()) server.closeIdleConnections();
  };
  const admit = async (incoming: IncomingMessage, out: ServerResponse): Promise<void> => {
    if (incoming.rawHeaders.length / 2 > maxHeadersCount) return refuseExcessHeaders({ incoming, out });
    if (lifecycle.isStopping() || inFlight >= maxInFlight) return refuseOverload({ incoming, out });
    inFlight += 1;
    // Count until the response settles, not until the dispatcher returns (it may hand off a stream).
    return runAdmittedRequest({ incoming, out, dispatcher, release, responseSettled });
  };
  server.on('request', (incoming, out) => {
    void orFallback(
      { work: () => admit(incoming, out), fallback: undefined, step: 'Dispatch raw HTTP request' },
      { observe: () => { out.destroy(); } },
    );
  });
  return lifecycle;
}
