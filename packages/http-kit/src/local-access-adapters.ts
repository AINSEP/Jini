import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { decideLocalAccess, type LocalAccessMode, type LocalAccessPolicy } from './local-access-policy.js';

export interface LocalAccessModeStore {
  get(): LocalAccessMode;
  set(required: { mode: LocalAccessMode }): Promise<LocalAccessMode>;
  subscribe(listener: (mode: LocalAccessMode) => void): () => void;
}

export interface LocalAccessOptions extends Omit<LocalAccessPolicy, 'mode'> {
  readonly modes: LocalAccessModeStore;
  /** Classify by the host's route table before reading the body. */
  readonly credentialForRequest?: (request: IncomingMessage) => LocalAccessPolicy['credential'];
  readonly isUpload?: (request: IncomingMessage) => boolean;
}

function admit({ request, options, upload, upgrade = false }: {
  request: IncomingMessage; options: LocalAccessOptions; upload: boolean; upgrade?: boolean;
}) {
  const { modes, credentialForRequest, ...policy } = options;
  const credential = credentialForRequest?.(request);
  const target = request.url ?? '';
  const query = target.indexOf('?');
  const path = query === -1 ? target : target.slice(0, query);
  const result = decideLocalAccess({
    rawHeaders: request.rawHeaders,
    path,
    basePath: expressBaseUrl(request),
    upgrade,
    method: request.method ?? '',
    route: upload ? 'upload' : 'json',
  }, { ...policy, mode: modes.get(), ...(credential !== undefined && { credential }) });
  if (result.ok && result.rewritePath !== undefined) {
    const rewritten = result.rewritePath + (query === -1 ? '' : target.slice(query));
    request.url = rewritten;
    // Express keeps the initial URL separately for routers and downstream logging.
    if ('originalUrl' in request) request.originalUrl = expressBaseUrl(request) + rewritten;
  }
  return result;
}

function expressBaseUrl(request: IncomingMessage) {
  return 'baseUrl' in request && typeof request.baseUrl === 'string' ? request.baseUrl : '';
}

/**
 * Mount before CORS and body parsers. The local surface needs no CORS grants.
 * Hosts that opt in to serving opaque browser previews configure their own CORS responses.
 */
export function createLocalAccessMiddleware(options: LocalAccessOptions) {
  return (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    const result = admit({ request, options, upload: options.isUpload?.(request) === true });
    if (result.ok) return next();
    response.removeHeader('Access-Control-Allow-Origin');
    response.removeHeader('Access-Control-Allow-Private-Network');
    response.writeHead(result.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(result));
  };
}

export type LocalUpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

/** Install as the sole upgrade listener. EventEmitter cannot prevent a sibling from accepting. */
export function createLocalAccessUpgradeGuard({ accept, ...options }: LocalAccessOptions & { accept: LocalUpgradeHandler }): LocalUpgradeHandler {
  return (request, socket, head) => {
    const result = admit({ request, options, upload: false, upgrade: true });
    if (result.ok) {
      accept(request, socket, head);
      return;
    }
    const body = JSON.stringify(result);
    socket.end([
      'HTTP/1.1 ' + result.status + ' Local access refused',
      'Connection: close', 'Content-Type: application/json',
      'Content-Length: ' + Buffer.byteLength(body), '', body,
    ].join('\r\n'));
  };
}
