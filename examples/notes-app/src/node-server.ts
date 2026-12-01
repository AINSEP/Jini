/**
 * @file Plain Node `http` adapter for `@jini-ai/core/contracts/server`'s `Server` contract.
 *
 * Core owns route matching; this adapter owns the socket, request conversion and response writes.
 */
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { createRouteTable, type RouteTable, type Server } from '@jini-ai/core/contracts/server';

export interface NodeServer extends Server {
  listen(required: { port: number; host?: string }): Promise<{ port: number }>;
  close(): Promise<void>;
}

function toRequest(
  { incoming, origin, signal }: { incoming: IncomingMessage; origin: string; signal: AbortSignal },
  _optional: Record<string, never> = {},
): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  const method = incoming.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  return new Request(new URL(incoming.url ?? '/', origin), {
    method,
    headers,
    signal,
    ...(hasBody ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: 'half' } : {}),
  } as RequestInit);
}

async function writeResponse({ response, out }: { response: Response; out: ServerResponse }, _optional: Record<string, never> = {}): Promise<void> {
  out.statusCode = response.status;
  // Set-Cookie cannot be comma-joined (cookie dates contain commas) and `setHeader` per value keeps
  // only the last, so each cookie is appended as its own header line.
  const hasGetSetCookie = typeof response.headers.getSetCookie === 'function';
  const cookies: string[] = hasGetSetCookie ? response.headers.getSetCookie() : [];
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') out.setHeader(name, value);
    else if (!hasGetSetCookie) cookies.push(value);
  });
  for (const cookie of cookies) out.appendHeader('set-cookie', cookie);
  if (!response.body) {
    out.end();
    return;
  }
  out.flushHeaders();
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) out.write(chunk);
  out.end();
}

function plain({ status, text }: { status: number; text: string }, { headers = {} }: { headers?: Record<string, string> } = {}): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } });
}

/** Answers an unmatched request instead of the adapter's 404; `undefined` keeps the 404. */
export type UnmatchedHook = (required: { request: Request }) => Response | undefined | Promise<Response | undefined>;

export interface NodeServerOptions {
  /** Called only when no route matches the path (never for a matched path with another method). */
  readonly onUnmatched?: UnmatchedHook;
  /** Receives every handler/hook failure before the 500 is sent. Default: `console.error`. */
  readonly reportError?: (required: { error: unknown }) => void;
}

async function dispatch(
  { table, incoming, out }: { table: RouteTable; incoming: IncomingMessage; out: ServerResponse },
  { onUnmatched }: { onUnmatched?: UnmatchedHook | undefined } = {},
): Promise<void> {
  const abort = new AbortController();
  out.on('close', () => { if (!out.writableFinished) abort.abort(); });
  const request = toRequest({ incoming, origin: `http://${incoming.headers.host ?? 'localhost'}`, signal: abort.signal });
  const hit = table.match({ method: request.method, pathname: new URL(request.url).pathname });
  if (hit.kind === 'method-not-allowed') {
    await writeResponse({ response: plain({ status: 405, text: 'Method Not Allowed' }, { headers: { allow: hit.allow.join(', ') } }), out });
    return;
  }
  if (hit.kind !== 'route') {
    const answer = onUnmatched ? await onUnmatched({ request }) : undefined;
    await writeResponse({ response: answer ?? plain({ status: 404, text: 'Not Found' }), out });
    return;
  }
  const isHead = request.method === 'HEAD';
  const address = incoming.socket.remoteAddress;
  const response = await hit.route.handler({ request, params: hit.params, ...(address ? { client: { address } } : {}) });
  if (isHead) await response.body?.cancel();
  await writeResponse({ response: isHead ? new Response(null, { status: response.status, headers: response.headers }) : response, out });
}

export function createNodeServer(_required: Record<string, never> = {}, options: NodeServerOptions = {}): NodeServer {
  const { onUnmatched, reportError = ({ error }) => console.error('node-server: handler failed', error) } = options;
  const table = createRouteTable();
  let http: HttpServer | undefined;

  const onFailure = ({ error, out }: { error: unknown; out: ServerResponse }): void => {
    reportError({ error });
    if (!out.headersSent) writeResponse({ response: plain({ status: 500, text: 'Internal Server Error' }), out }).catch(() => out.destroy());
    else out.destroy();
  };

  return {
    route({ method, path, handler }) {
      try {
        table.route({ method, path, handler });
      } catch (error) {
        // Keep the sample's duplicate-registration diagnostic; other validation errors still propagate.
        if (!(error instanceof Error) || error.message !== `The route ${method} ${path} is registered twice. Remove one of the two registrations.`) throw error;
        throw new Error(`node-server: route ${method} ${path} is already registered`);
      }
    },
    listen({ port, host = '127.0.0.1' }) {
      http = createServer((incoming, out) => {
        dispatch({ table, incoming, out }, { onUnmatched }).catch((error: unknown) => onFailure({ error, out }));
      });
      const server = http;
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const address = server.address();
          resolve({ port: typeof address === 'object' && address ? address.port : port });
        });
      });
    },
    close() {
      const server = http;
      if (!server) return Promise.resolve();
      return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}
