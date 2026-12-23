import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { decideLocalAccess, type LocalAccessMode, type LocalAccessOutcome, type LocalAccessPolicy } from './local-access-policy.js';

export interface LocalAccessModeStore {
  get(): LocalAccessMode;
  set(required: { mode: LocalAccessMode }): Promise<LocalAccessMode>;
  subscribe(listener: (mode: LocalAccessMode) => void): () => void;
}

export interface LocalAccessOptions extends Omit<LocalAccessPolicy, 'mode'> {
  readonly modes: LocalAccessModeStore;
  /** Classify by the host's route table before reading the body. */
  readonly credentialForRequest?: (request: IncomingMessage) => LocalAccessPolicy['credential'];
  /** Called for admitted launcher requests after removing the credential header. */
  readonly onLauncherRequest?: (request: IncomingMessage) => void;
  readonly isUpload?: (request: IncomingMessage) => boolean;
}

function admit({ request, options, upgrade = false }: {
  request: IncomingMessage; options: LocalAccessOptions; upgrade?: boolean;
}) {
  const { modes, credentialForRequest, isUpload, onLauncherRequest, ...policy } = options;
  const rawHeaders = request.rawHeaders;
  if (policy.launcherCredential) stripLauncherHeader(request, policy.launcherCredential.header.toLowerCase());
  const upload = !upgrade && isUpload?.(request) === true;
  const credential = credentialForRequest?.(request);
  const [path, query] = splitRequestTarget(request.url ?? '');
  const result = decideLocalAccess({
    rawHeaders,
    path,
    basePath: expressBaseUrl(request),
    upgrade,
    method: request.method ?? '',
    route: upload ? 'upload' : 'json',
  }, { ...policy, mode: modes.get(), ...(credential !== undefined && { credential }) });
  if (result.ok) applyAdmission(request, result, query, onLauncherRequest);
  return result;
}

function splitRequestTarget(target: string): [path: string, query: string] {
  const index = target.indexOf('?');
  return index === -1 ? [target, ''] : [target.slice(0, index), target.slice(index)];
}

function applyAdmission(
  request: IncomingMessage,
  result: Extract<LocalAccessOutcome, { ok: true }>,
  query: string,
  onLauncherRequest: LocalAccessOptions['onLauncherRequest'],
) {
  if (result.rewritePath !== undefined) rewriteRequestPath(request, result.rewritePath + query);
  if (result.launcher) onLauncherRequest?.(request);
}

function stripLauncherHeader(request: IncomingMessage, header: string) {
  const remaining: string[] = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index]!.toLowerCase() !== header) {
      remaining.push(request.rawHeaders[index]!, request.rawHeaders[index + 1]!);
    }
  }
  if (remaining.length === request.rawHeaders.length) return;
  // Node can cache both views of the original header list independently.
  delete request.headers[header];
  delete request.headersDistinct[header];
  request.rawHeaders = remaining;
}

function rewriteRequestPath(request: IncomingMessage, rewritten: string) {
  request.url = rewritten;
  // Express keeps the initial URL separately for routers and downstream logging.
  if ('originalUrl' in request) request.originalUrl = expressBaseUrl(request) + rewritten;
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
    const result = admit({ request, options });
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
    const result = admit({ request, options, upgrade: true });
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
