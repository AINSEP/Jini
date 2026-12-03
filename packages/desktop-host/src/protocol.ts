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

export async function handleProtocolProxyRequest({ request, targetBaseUrl }: { request: Request; targetBaseUrl: string }, { nativeFetch = globalThis.fetch, fetchImpl = ({ request }) => nativeFetch(request), reporter }: { nativeFetch?: typeof globalThis.fetch; fetchImpl?: ProtocolFetch; reporter?: Pick<ErrorReporter, 'record'> } = {}
): Promise<Response> {
  try {
    const target = buildProtocolProxyTargetUrl({ targetBaseUrl, requestUrl: request.url });
    return await fetchImpl({ request: new Request(target, request) });
  } catch (error) {
    return buildProxyErrorResponse({ error, reporter });
  }
}

export interface ProtocolSchemeRegistration {
  scheme: string;
  entryUrl: string;
}

export interface ProtocolHandlerPort {
  registerSchemeProxy({ scheme, targetBaseUrl }: { scheme: string; targetBaseUrl: string }): ProtocolSchemeRegistration;
}

export function schemeEntryUrl({ scheme }: { scheme: string }): string {
  return `${scheme}://app/`;
}
