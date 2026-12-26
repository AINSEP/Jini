/**
 * `@jini-ai/capability-providers/adapters/ws` — the one real, production-quality
 * `RealtimeProvider` adapter this package ships, using WebSockets (the `ws`
 * package): a self-contained pub/sub server, no external hosted-realtime-service
 * dependency (no Pusher/Ably/Supabase Realtime).
 *
 * Lives at this separate entry point (not the package's main
 * `@jini-ai/capability-providers` barrel) so importing the port
 * interface/types/DI tokens never forces a consumer — or a bundler that
 * can't resolve Node-only packages — to also resolve `ws`. Import from here
 * only when you actually want this concrete adapter.
 */
import { createRequire } from 'node:module';
import { loadOptionalPeer } from '@jini-ai/core/optional-peer';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { WebSocketServer, ServerOptions, WebSocket } from 'ws';

const require = createRequire(import.meta.url);
import type { RealtimeHandler, RealtimeProvider, RealtimeUnsubscribe } from '../../realtime.js';

/** WebSocket `readyState` value meaning "open and ready to communicate" (WHATWG WebSocket spec; `ws`'s `WebSocket.OPEN` is the same constant `1`). Spelled out locally so `WebSocketRealtimeProvider`'s core class has no runtime import of `ws` — only the `RealtimeWebSocketLike`/`RealtimeWebSocketServerLike` structural types below, and the `createWebSocketRealtimeProvider` factory, actually touch the real package. */
const WEBSOCKET_OPEN_STATE = 1;

/**
 * The minimal structural subset of a `ws` `WebSocket` connection this adapter depends on. A native socket is adapted by the factory; tests construct a plain fake
 * (an `EventEmitter`-backed object) satisfying the same shape, so `WebSocketRealtimeProvider`'s
 * core logic is fully unit-testable with zero real sockets/ports.
 */
export interface RealtimeWebSocketLike {
  readonly readyState: number;
  send(required: { data: string }): void;
  on(required: { event: 'message'; listener: (data: unknown) => void }): void;
  on(required: { event: 'close'; listener: () => void }): void;
  on(required: { event: 'error'; listener: (err: Error) => void }): void;
}

/** The minimal structural subset of a `ws` `WebSocketServer` this adapter depends on. */
export interface RealtimeWebSocketServerLike {
  on(required: { event: 'connection'; listener: (socket: RealtimeWebSocketLike) => void }): void;
  onError?(required: { listener: (error: Error) => void }): void;
}

export interface WebSocketRealtimeProviderOptions {
  /** The (real or fake) WebSocket server to accept subscriber connections from. */
  readonly server: RealtimeWebSocketServerLike;
}

interface RealtimeDiagnostics {
  readonly reporter?: Pick<ErrorReporter, 'record'>;
}

interface ClientMessage {
  readonly type: 'subscribe' | 'unsubscribe';
  readonly channel: string;
}

/** Parses one inbound client message. Returns `null` for anything not shaped like `{type: 'subscribe'|'unsubscribe', channel: string}` — malformed/unrecognized messages are silently ignored rather than closing the connection, matching a pub/sub transport's normal tolerance for unknown message shapes (e.g. a future protocol version). */
function parseClientMessage(raw: unknown): ClientMessage | null {
  let text: string;
  if (typeof raw === 'string') {
    text = raw;
  } else if (Buffer.isBuffer(raw)) {
    text = raw.toString('utf8');
  } else if (raw instanceof ArrayBuffer) {
    text = Buffer.from(raw).toString('utf8');
  } else {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  if ((obj.type !== 'subscribe' && obj.type !== 'unsubscribe') || typeof obj.channel !== 'string') return null;
  return { type: obj.type, channel: obj.channel };
}

/**
 * `RealtimeProvider` adapter using WebSockets: a self-contained pub/sub server, no external
 * hosted-realtime-service dependency. Two subscriber shapes fan out from the same `publish()`:
 *
 * 1. **In-process** subscribers registered via `subscribe()` — called synchronously, exactly
 *    like the in-memory reference adapter (same handler-Set-per-channel bookkeeping).
 * 2. **Remote WebSocket clients** — connect through the injected server, then send
 *    `{"type":"subscribe","channel":"..."}` / `{"type":"unsubscribe","channel":"..."}` JSON
 *    messages to opt in/out of channels. `publish()` sends each currently-subscribed, still-open
 *    socket a `{"type":"event","channel":"...","event":...}` JSON message. A closed connection is
 *    cleaned out of every channel it was subscribed to.
 *
 * The constructor takes a `RealtimeWebSocketServerLike` — structurally satisfied by a real
 * `ws.WebSocketServer` (see `createWebSocketRealtimeProvider` below) or, in tests, a fake with no
 * real socket/port — so the channel-routing/subscription-bookkeeping core here is fully
 * unit-testable without any real network I/O.
 */
export class WebSocketRealtimeProvider implements RealtimeProvider {
  private readonly handlersByChannel = new Map<string, Set<RealtimeHandler>>();
  private readonly socketsByChannel = new Map<string, Set<RealtimeWebSocketLike>>();

  private readonly reporter: RealtimeDiagnostics['reporter'];

  constructor({ server }: WebSocketRealtimeProviderOptions, { reporter }: RealtimeDiagnostics = {}) {
    this.reporter = reporter;
    server.onError?.({ listener: error => this.reportFailure({ error, step: 'Handle realtime server error' }) });
    server.on({ event: 'connection', listener: socket => this.handleConnection(socket) });
  }

  private reportFailure({ error, step }: { error: unknown; step: string }, _optional = {}): void {
    try { this.reporter?.record({ error, step, operation: 'realtime.websocket' }); }
    catch { /* A diagnostic failure cannot interrupt delivery or socket cleanup. */ }
  }

  private async deliver({ work }: { work: () => void }, _optional = {}): Promise<void> {
    try { await work(); }
    catch (error) { this.reportFailure({ error, step: 'Deliver realtime publication' }); }
  }

  private handleConnection(socket: RealtimeWebSocketLike): void {
    const subscribedChannels = new Set<string>();

    socket.on({ event: 'message', listener: (raw) => {
      const message = parseClientMessage(raw);
      if (!message) return;
      if (message.type === 'subscribe') {
        subscribedChannels.add(message.channel);
        this.socketsFor(message.channel).add(socket);
      } else {
        subscribedChannels.delete(message.channel);
        this.removeSocket(message.channel, socket);
      }
    } });

    socket.on({ event: 'close', listener: () => {
      for (const channel of subscribedChannels) {
        this.removeSocket(channel, socket);
      }
      subscribedChannels.clear();
    } });

    // `ws` always follows an 'error' with a 'close' for the same socket, which already
    // performs the subscription cleanup above; there is nothing additional to do here beyond reporting.
    socket.on({ event: 'error', listener: error => this.reportFailure({ error, step: 'Handle realtime socket error' }) });
  }

  private removeSocket(channel: string, socket: RealtimeWebSocketLike): void {
    const sockets = this.socketsByChannel.get(channel);
    if (sockets?.delete(socket) && sockets.size === 0) this.socketsByChannel.delete(channel);
  }

  private socketsFor(channel: string): Set<RealtimeWebSocketLike> {
    let sockets = this.socketsByChannel.get(channel);
    if (!sockets) {
      sockets = new Set();
      this.socketsByChannel.set(channel, sockets);
    }
    return sockets;
  }

  private handlersFor(channel: string): Set<RealtimeHandler> {
    let handlers = this.handlersByChannel.get(channel);
    if (!handlers) {
      handlers = new Set();
      this.handlersByChannel.set(channel, handlers);
    }
    return handlers;
  }

  async publish<T>({ channel, event }: { channel: string; event: T }): Promise<void> {
    const handlers = this.handlersByChannel.get(channel);
    if (handlers) {
      for (const handler of [...handlers]) void this.deliver({ work: () => handler({ event }) });
    }

    const sockets = this.socketsByChannel.get(channel);
    if (sockets && sockets.size > 0) {
      const payload = JSON.stringify({ type: 'event', channel, event });
      for (const socket of [...sockets]) {
        if (socket.readyState === WEBSOCKET_OPEN_STATE) void this.deliver({ work: () => socket.send({ data: payload }) });
      }
    }
  }

  subscribe<T>({ channel, handler }: { channel: string; handler: RealtimeHandler<T> }): RealtimeUnsubscribe {
    const handlers = this.handlersFor(channel);
    // Each unsubscribe owns one registration, even when callbacks are reused.
    const subscription: RealtimeHandler<T> = message => handler(message);
    handlers.add(subscription as RealtimeHandler);
    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      if (handlers.delete(subscription as RealtimeHandler) && handlers.size === 0) {
        this.handlersByChannel.delete(channel);
      }
    };
  }
}

export interface CreateWebSocketRealtimeProviderOptions {
  /** Passed straight through to `ws`'s `WebSocketServer` constructor — e.g. `{ port: 8080 }` to listen standalone, or `{ server: httpServer }`/`{ noServer: true }` to share an existing HTTP server's upgrade handling. */
  readonly wsOptions: ServerOptions;
}

/** The optional createServer port injects server construction; native ws is the default adapter. The real, production entry point: constructs an actual `ws.WebSocketServer` and wires a `WebSocketRealtimeProvider` to it. Callers that want to inject a fake server for tests should construct `WebSocketRealtimeProvider` directly instead. */
export function createWebSocketRealtimeProvider(
  options: CreateWebSocketRealtimeProviderOptions,
  optional: RealtimeDiagnostics & { createServer?: (required: { wsOptions: ServerOptions }) => WebSocketServer } = {},
): { readonly provider: WebSocketRealtimeProvider; readonly server: WebSocketServer } {
  const server = (optional.createServer ?? createNativeServer)({ wsOptions: options.wsOptions });
  const provider = new WebSocketRealtimeProvider({
    server: {
      on({ listener }) {
        server.on('connection', socket => listener(adaptWebSocket(socket)));
      },
      onError({ listener }) {
        server.on('error', listener);
      },
    },
  }, optional);
  return { provider, server };
}


/** Preserve synchronous construction and let host-injected servers work without the ws peer. */
function createNativeServer({ wsOptions }: { wsOptions: ServerOptions }): WebSocketServer {
  const { WebSocketServer } = loadOptionalPeer({ feature: 'WebSocket realtime adapter', dependency: 'ws', load: () => require('ws') as typeof import('ws') });
  return new WebSocketServer(wsOptions);
}


function adaptWebSocket(socket: WebSocket): RealtimeWebSocketLike {
  return {
    get readyState() { return socket.readyState; },
    send: ({ data }) => socket.send(data),
    on(required: { event: 'message'; listener: (data: unknown) => void } |
      { event: 'close'; listener: () => void } |
      { event: 'error'; listener: (err: Error) => void }) {
      if (required.event === 'message') socket.on('message', required.listener);
      else if (required.event === 'close') socket.on('close', required.listener);
      else socket.on('error', required.listener);
    },
  };
}
