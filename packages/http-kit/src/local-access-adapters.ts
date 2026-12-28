import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  decideLocalAccess, logFailedCallback, refuseFailedCallback, type LocalAccessCode, type LocalAccessMode, type LocalAccessOutcome, type LocalAccessPolicy,
} from './local-access-policy.js';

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
  /** Replace the `code` a refusal response carries, by reason. */
  readonly refusalCodes?: Partial<Record<LocalAccessCode, string>>;
  /** Replace the JSON body of a refusal response. Receives the reason, never request input. A thrown
   * or unserializable result falls back to the default body; the request stays refused. */
  readonly refusalBody?: (refusal: LocalAccessRefusal) => unknown;
}

export type LocalAccessRefusal = Extract<LocalAccessOutcome, { ok: false }>;

function refusalPayload(refusal: LocalAccessRefusal, { refusalCodes, refusalBody }: LocalAccessOptions): string {
  const fallback = JSON.stringify({ ...refusal, code: refusalCodes?.[refusal.code] ?? refusal.code });
  if (!refusalBody) return fallback;
  try {
    return JSON.stringify(refusalBody(refusal)) ?? fallback;
  } catch (error) {
    logFailedCallback({ callback: 'refusalBody', error });
    return fallback;
  }
}

function admit({ request, options, upgrade = false }: {
  request: IncomingMessage; options: LocalAccessOptions; upgrade?: boolean;
}) {
  const { modes, credentialForRequest, isUpload, onLauncherRequest, refusalCodes: _codes, refusalBody: _body, ...policy } = options;
  const originalHeaders = stripLauncherHeader(request, policy.launcherCredential?.header);
  let route: ReturnType<typeof classifyRoute>;
  try {
    route = classifyRoute(request, upgrade, isUpload);
  } catch (error) {
    // Guessing "not an upload" would apply another route's rules to this request.
    return refuseFailedCallback({ callback: 'isUpload', error, policy });
  }
  let credential: LocalAccessPolicy['credential'];
  try {
    credential = credentialForRequest?.(request);
  } catch (error) {
    // A throw here would end the process under a plain node:http listener or upgrade guard.
    return refuseFailedCallback({ callback: 'credentialForRequest', error, policy });
  }
  const [path, query] = splitRequestTarget(request.url ?? '');
  const result = decideLocalAccess({
    peerAddress: request.socket.remoteAddress,
    rawHeaders: originalHeaders ?? request.rawHeaders,
    path,
    basePath: expressBaseUrl(request),
    upgrade,
    method: request.method ?? '',
    route,
  }, { ...policy, mode: modes.get(), ...(credential !== undefined && { credential }) });
  applyAdmission(request, result, query, onLauncherRequest);
  return result;
}

function classifyRoute(request: IncomingMessage, upgrade: boolean, isUpload: LocalAccessOptions['isUpload']) {
  return !upgrade && isUpload?.(request) === true ? 'upload' : 'json';
}

function splitRequestTarget(target: string): [path: string, query: string] {
  const index = target.indexOf('?');
  return index === -1 ? [target, ''] : [target.slice(0, index), target.slice(index)];
}

function applyAdmission(
  request: IncomingMessage,
  result: LocalAccessOutcome,
  query: string,
  onLauncherRequest: LocalAccessOptions['onLauncherRequest'],
) {
  if (!result.ok) return;
  if (result.rewritePath !== undefined) rewriteRequestPath(request, result.rewritePath + query);
  if (!result.launcher) return;
  try {
    onLauncherRequest?.(request);
  } catch (error) {
    // The callback observes an admitted request, so its failure does not change the admission.
    logFailedCallback({ callback: 'onLauncherRequest', error });
  }
}

function stripLauncherHeader(request: IncomingMessage, configuredName: string | undefined) {
  if (typeof configuredName !== 'string' || !configuredName) return undefined;
  const header = configuredName.toLowerCase();
  const original = request.rawHeaders;
  const remaining: string[] = [];
  for (let index = 0; index < original.length; index += 2) {
    if (original[index]!.toLowerCase() !== header) {
      remaining.push(original[index]!, original[index + 1]!);
    }
  }
  if (remaining.length === original.length) return undefined;
  // Node can cache both views of the original header list independently.
  delete request.headers[header];
  delete request.headersDistinct[header];
  request.rawHeaders = remaining;
  return original;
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
 * The one exception is opt-in `opaqueOrigin: 'bearer-only'` access: a host that supports browser previews
 * handles their CORS preflights separately. Hosts serving opaque assets also configure their own CORS responses.
 */
export function createLocalAccessMiddleware(options: LocalAccessOptions) {
  return (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    const result = admit({ request, options });
    if (result.ok) return next();
    response.removeHeader('Access-Control-Allow-Origin');
    response.removeHeader('Access-Control-Allow-Private-Network');
    response.writeHead(result.status, { 'Content-Type': 'application/json' });
    response.end(refusalPayload(result, options));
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
    const body = refusalPayload(result, options);
    // The refused socket is ours alone: without a listener, a client reset would be an uncaught error.
    socket.on('error', () => socket.destroy());
    socket.end([
      'HTTP/1.1 ' + result.status + ' Local access refused',
      'Connection: close', 'Content-Type: application/json',
      'Content-Length: ' + Buffer.byteLength(body), '', body,
    ].join('\r\n'));
  };
}
