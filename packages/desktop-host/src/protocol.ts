import { UNAVAILABLE_ERROR_ID, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';

export interface ProtocolProxyErrorBody {
  error: string;
  message: string;
  code?: string;
  /** A fixed service label, safe to display in place of a request URL. */
  target: string;
  errorId?: string;
}

const NETWORK_FAILURES = {
  ECONNREFUSED: 'The local service refused the connection.',
  ECONNRESET: 'The connection to the local service closed.',
  ETIMEDOUT: 'The local service took too long to respond.',
  ENOTFOUND: 'The local service address could not be found.',
} as const;

function networkCode(error: unknown): keyof typeof NETWORK_FAILURES | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && Object.hasOwn(NETWORK_FAILURES, code)
    ? code as keyof typeof NETWORK_FAILURES : undefined;
}

function buildProxyErrorResponse({ error, reporter }: { error: unknown; reporter: Pick<ErrorReporter, 'record'> | undefined }): Response {
  const errorId = orFallbackSync({
    work: () => reporter?.record({ error, step: 'Load desktop page', operation: 'desktop.protocol.proxy' }).errorId,
    fallback: undefined, step: 'Record desktop proxy failure',
  }) ?? UNAVAILABLE_ERROR_ID;
  const code = orFallbackSync({
    work: () => networkCode(error) ?? networkCode((error as { cause?: unknown } | null)?.cause),
    fallback: undefined, step: 'Classify desktop network failure',
  });
  const detail = code === undefined ? 'The desktop app could not load this page from the local service.' : NETWORK_FAILURES[code];
  const body: ProtocolProxyErrorBody = {
    error: 'JINI_PROTOCOL_PROXY_FAILED',
    message: `${detail} Reopen the page. (error ${errorId})`,
    target: 'local-service',
    errorId,
    ...(code === undefined ? {} : { code }),
  };
  return new Response(JSON.stringify(body), {
    status: 502,
    headers: { 'content-type': 'application/json' },
  });
}

export function buildProtocolProxyTargetUrl({ targetBaseUrl, requestUrl }: { targetBaseUrl: string; requestUrl: string }): string {
  const incoming = new URL(requestUrl);
  const target = new URL(targetBaseUrl);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  target.hash = incoming.hash;
  return target.toString();
}

export type ProtocolFetch = (args: { request: Request }) => Promise<Response>;

export interface ProtocolProxyPolicy {
  /** Validate an exact custom scheme authority, including the absence of user info and a port. */
  origin?: { scheme: string; authority: string };
  refuse?: (input: { request: Request; url: URL }) => Response | undefined;
  forwardHeaders?: readonly string[];
  injectHeaders?: (input: { request: Request; target: URL }) => HeadersInit;
  rejectRedirects?: boolean;
  badGateway?: () => Response;
}

function matchesAuthority(url: URL, { scheme, authority }: NonNullable<ProtocolProxyPolicy['origin']>): boolean {
  return url.protocol === scheme + ':' && url.host === authority &&
    url.username === '' && url.password === '' && url.port === '';
}

function forwardedRequest(request: Request, target: string, policy: ProtocolProxyPolicy): Request {
  const outbound = new Request(target, request);
  const headers = new Headers(outbound.headers);
  // An allowlist starts with an empty header set and copies only explicitly admitted fields.
  if (policy.forwardHeaders !== undefined) {
    for (const name of [...headers.keys()]) {
      if (!policy.forwardHeaders.some(allowed => allowed.toLowerCase() === name)) headers.delete(name);
    }
  }
  const injected = new Headers(policy.injectHeaders?.({ request, target: new URL(target) }));
  injected.forEach((value, name) => headers.set(name, value));
  return new Request(outbound, { headers, redirect: policy.rejectRedirects ? 'error' : outbound.redirect });
}

export async function handleProtocolProxyRequest(
  { request, targetBaseUrl }: { request: Request; targetBaseUrl: string },
  { nativeFetch = globalThis.fetch, fetchImpl = ({ request }) => nativeFetch(request), reporter, policy }: {
    nativeFetch?: typeof globalThis.fetch;
    fetchImpl?: ProtocolFetch;
    reporter?: Pick<ErrorReporter, 'record'>;
    policy?: ProtocolProxyPolicy;
  } = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    // Reject untrusted authority and routes before creating any upstream credentials.
    if (policy?.origin && !matchesAuthority(url, policy.origin)) return new Response(null, { status: 404 });
    const refused = policy?.refuse?.({ request, url });
    if (refused) return refused;
    const target = buildProtocolProxyTargetUrl({ targetBaseUrl, requestUrl: url.href });
    const outbound = policy ? forwardedRequest(request, target, policy) : new Request(target, request);
    const response = await fetchImpl({ request: outbound });
    // A custom fetch port can return redirects even with Request.redirect set to error.
    if (policy?.rejectRedirects && [301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      throw new Error('Local service returned a redirect');
    }
    return response;
  } catch (error) {
    return policy?.badGateway?.() ?? buildProxyErrorResponse({ error, reporter });
  }
}

export interface ProtocolSchemeRegistration {
  scheme: string;
  entryUrl: string;
}

export interface ProtocolSchemeInput {
  scheme: string;
  targetBaseUrl: string;
  authority?: string;
  policy?: Omit<ProtocolProxyPolicy, 'origin'>;
}

export interface ProtocolHandlerPort {
  registerSchemeProxy(input: ProtocolSchemeInput): ProtocolSchemeRegistration;
}

export function schemeEntryUrl({ scheme, authority = 'app' }: { scheme: string; authority?: string }): string {
  return `${scheme}://${authority}/`;
}
