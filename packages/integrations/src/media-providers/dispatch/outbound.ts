import type { MediaRenderContext } from '@jini-ai/core/contracts/site/media-provider-contribution';
import type { HttpClientPort, HttpRequest, RequestRedirect } from '@jini-ai/core/primitives';

// Fetch options plus the opaque legacy value refused before I/O; no ambient Undici type is needed.
export type MediaWireRequestInit = Omit<RequestInit, 'dispatcher'> & MediaRenderContext['requestInit'];

/** The wire options media outbound hands the injected guarded fetch. */
export interface MediaGuardedFetchOptions {
  readonly method?: HttpRequest['method'];
  readonly headers?: ConstructorParameters<typeof Headers>[0];
  readonly body?: string | URLSearchParams;
  readonly signal?: AbortSignal;
  readonly redirect?: RequestRedirect;
  /** Deadline over DNS, redirects and the complete decoded body. */
  readonly totalDeadlineMs?: number;
}

/** Projects a guarded client's complete, bounded response into a fetch `Response`.
 * Composition binds the platform's guarded fetch adapter (see `node.ts`); this module never imports one.
 */
export type MediaGuardedFetch = (
  required: { client: HttpClientPort; url: string; timeoutMs: number },
  options?: MediaGuardedFetchOptions,
) => Promise<Response>;

/** The host supplies a policy-enforcing client, never a raw fetch implementation. */
export interface MediaOutboundOptions {
  /** Required for network I/O. Pure context/request builders may omit it. */
  readonly httpClient?: HttpClientPort;
  /** Required for network I/O alongside `httpClient`. Pure context/request builders may omit it. */
  readonly guardedFetch?: MediaGuardedFetch;
}

export const defaultMediaOutboundMessages = {
  unsupportedMethod: 'Unsupported media HTTP method',
  unsupportedBody: 'Media HTTP body must be a string or URLSearchParams',
  dispatcherRefused: 'Configure media connection pooling on the guarded HTTP client',
  urlCredentialsBlocked: 'URL credentials blocked',
};

/** Adapt the fetch-shaped vendor wire request without allowing it to override peer pinning.
 * DNS and decoded-body work share the original timeout backstop. Redirects are refused,
 * including for explicitly enabled private-network development clients.
 * @throws Policy refusals, DNS/transport failures, unsupported bodies or methods.
 * @complexity O(h + b) for h headers and b bounded decoded response bytes.
 */
export async function fetchMediaOutbound(
  { url, timeoutMs, httpClient, guardedFetch }: { url: string; timeoutMs: number; httpClient: HttpClientPort; guardedFetch: MediaGuardedFetch },
  { init = {} }: { init?: MediaWireRequestInit } = {},
): Promise<Response> {
  // Every wire refusal happens before any I/O starts.
  const { method, body } = validateMediaWireRequest({ init });
  const client = requireMediaHttpClient({ httpClient });
  return requireMediaGuardedFetch({ guardedFetch })({ client, url, timeoutMs }, {
    method,
    ...(init.headers === undefined ? {} : { headers: init.headers }),
    ...(body == null ? {} : { body }),
    ...(init.signal == null ? {} : { signal: init.signal }),
    totalDeadlineMs: timeoutMs,
    redirect: 'error',
  });
}

/** Refuse, in this order: a raw dispatcher, a method outside the guarded client's set, a non-text body.
 * @throws TypeError carrying the matching diagnostic.
 */
function validateMediaWireRequest(
  { init }: { init: MediaWireRequestInit },
): { method: HttpRequest['method']; body: string | URLSearchParams | null | undefined } {
  if (init.dispatcher !== undefined) throw new TypeError(defaultMediaOutboundMessages.dispatcherRefused);
  const method = (init.method ?? 'GET').toUpperCase();
  if (!isMediaMethod(method)) throw new TypeError(defaultMediaOutboundMessages.unsupportedMethod);
  const body = init.body;
  if (body != null && typeof body !== 'string' && !(body instanceof URLSearchParams)) {
    throw new TypeError(defaultMediaOutboundMessages.unsupportedBody);
  }
  return { method, body };
}

/** Resolve the trusted client on legacy context carriers without constructing a fallback.
 * @throws TypeError before I/O if a standalone renderer/runtime has no injected client.
 */
export function requireMediaHttpClient({ httpClient }: Pick<MediaOutboundOptions, 'httpClient'>): HttpClientPort {
  if (!httpClient) throw new TypeError('Media outbound requires an injected guarded HttpClientPort');
  return httpClient;
}

/** Resolve the injected guarded fetch on context carriers without constructing a fallback.
 * @throws TypeError before I/O if a standalone renderer/runtime has no injected guarded fetch.
 */
export function requireMediaGuardedFetch({ guardedFetch }: Pick<MediaOutboundOptions, 'guardedFetch'>): MediaGuardedFetch {
  if (!guardedFetch) throw new TypeError('Media outbound requires an injected guarded fetch');
  return guardedFetch;
}

const MEDIA_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
function isMediaMethod(method: string): method is HttpRequest['method'] {
  return MEDIA_METHODS.has(method);
}
