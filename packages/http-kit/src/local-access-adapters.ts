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
  readonly isUpload?: (request: IncomingMessage) => boolean;
}

function admit({ request, options, upload }: {
  request: IncomingMessage; options: LocalAccessOptions; upload: boolean;
}) {
  const { origin, secret, modes, opaqueOrigin } = options;
  return decideLocalAccess({
    rawHeaders: request.rawHeaders,
    method: request.method ?? '',
    route: upload ? 'upload' : 'json',
  }, { origin, secret, mode: modes.get(), ...(opaqueOrigin !== undefined && { opaqueOrigin }) });
}

/**
 * Mount before CORS and body parsers. The local surface needs no CORS grants.
 * The one exception is opt-in `opaqueOrigin: 'bearer-only'` access: a host that supports browser previews
 * handles their CORS preflights separately.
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
    const result = admit({ request, options, upload: false });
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
