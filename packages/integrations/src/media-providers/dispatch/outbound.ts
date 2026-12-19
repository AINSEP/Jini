import type { MediaWireRequestInit } from '@jini-ai/core/contracts/site/media-provider-contribution';
import type { HttpClientPort, HttpRequest, RequestRedirect } from '@jini-ai/core/primitives';

/** Untrusted wire input: dispatchers are only carried to the guard, which refuses every value. */
export type MediaOutboundRequestInit = MediaWireRequestInit;

/** The wire options media outbound hands the injected guarded fetch. */
export interface MediaGuardedFetchOptions {
  readonly method?: HttpRequest['method'];
  readonly headers?: ConstructorParameters<typeof Headers>[0];
  readonly body?: string | URLSearchParams | Uint8Array;
  readonly maxResponseBytes?: number;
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

/** Streaming extension supplied by the host's existing guarded client. */
export interface MediaStreamingHttpClient extends HttpClientPort {
  withBody<T>(input: {
    request: HttpRequest;
    consume: (response: { status: number; body: AsyncIterable<Uint8Array> }) => Promise<T>;
  }, options?: { redirect?: RequestRedirect }): Promise<T>;
}

/** The host supplies a policy-enforcing client, never a raw fetch implementation. */
export interface MediaOutboundOptions {
  /** Override caller-facing transport diagnostics without changing policy. */
  readonly outboundMessages?: Partial<typeof defaultMediaOutboundMessages>;
  /** Required for network I/O. Pure context/request builders may omit it. */
  readonly httpClient?: HttpClientPort;
  /** Required for network I/O alongside `httpClient`. Pure context/request builders may omit it. */
  readonly guardedFetch?: MediaGuardedFetch;
  /** @deprecated Configure allowPrivateNetwork on the explicit Node client adapter instead. */
  readonly allowPrivateNetwork?: boolean;
}

export const defaultMediaOutboundMessages = {
  unsupportedMethod: 'Unsupported media HTTP method',
  unsupportedBody: 'Media HTTP body must be a string or URLSearchParams',
  dispatcherRefused: 'Configure media connection pooling on the guarded HTTP client',
  dnsResolutionFailed: 'DNS resolution failed',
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
  { init = {}, outboundMessages, multipart, maxResponseBytes }: Omit<MediaOutboundOptions, 'httpClient' | 'guardedFetch'> & { init?: MediaOutboundRequestInit; multipart?: FormData; maxResponseBytes?: number } = {},
): Promise<Response> {
  const messages = { ...defaultMediaOutboundMessages, ...outboundMessages };
  // Every wire refusal happens before any I/O starts.
  const { method, body } = validateMediaWireRequest({ init, messages });
  const client = requireMediaHttpClient({ httpClient });
  // Keep ordinary requests synchronous up to the guarded fetch call so caller cancellation reaches an in-flight request.
  const payload = multipart === undefined ? outboundPayload(init, body) : await encodeMultipart(init, multipart);
  return requireMediaGuardedFetch({ guardedFetch })({ client, url, timeoutMs }, {
    method,
    ...payload,
    ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
    ...(init.signal == null ? {} : { signal: init.signal }),
    totalDeadlineMs: timeoutMs,
    redirect: 'error',
  });
}

function outboundPayload(
  init: MediaOutboundRequestInit, body: string | URLSearchParams | null | undefined,
): Pick<MediaGuardedFetchOptions, 'headers' | 'body'> {
  return {
    ...(init.headers === undefined ? {} : { headers: init.headers }),
    ...(body == null ? {} : { body }),
  };
}

async function encodeMultipart(init: MediaOutboundRequestInit, multipart: FormData): Promise<Pick<MediaGuardedFetchOptions, 'headers' | 'body'>> {
  // Only the adapter-supplied multipart field may introduce binary uploads.
  const encoded = new Response(multipart);
  const headers = new Headers(init.headers);
  headers.set('content-type', encoded.headers.get('content-type')!);
  return { headers, body: new Uint8Array(await encoded.arrayBuffer()) };
}

/** Refuse, in this order: a raw dispatcher, a method outside the guarded client's set, a non-text body.
 * @throws TypeError carrying the matching (possibly host-overridden) message.
 */
function validateMediaWireRequest(
  { init, messages }: { init: MediaOutboundRequestInit; messages: typeof defaultMediaOutboundMessages },
): { method: HttpRequest['method']; body: string | URLSearchParams | null | undefined } {
  if (init.dispatcher !== undefined) throw new TypeError(messages.dispatcherRefused);
  const method = (init.method ?? 'GET').toUpperCase();
  if (!isMediaMethod(method)) throw new TypeError(messages.unsupportedMethod);
  const body = init.body;
  if (body != null && typeof body !== 'string' && !(body instanceof URLSearchParams)) {
    throw new TypeError(messages.unsupportedBody);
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
