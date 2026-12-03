import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { JsonRouteAuthorize, RawRouteInputContext } from '@jini-ai/core/contracts/server';

/** The owner routes expose only the raw capabilities their injected host ports need. */
export interface OwnerRawRoute<Deps> {
  readonly method: 'get' | 'post';
  readonly path: string;
  readonly bufferedReply: true;
  readonly responseHeaders: Readonly<Record<string, string>>;
  readonly readHeaders: readonly string[];
  handle(required: { readonly raw: RawRouteInputContext; readonly deps: Deps; readonly context: undefined; readonly authorize: JsonRouteAuthorize }, optional: { readonly signal: AbortSignal; readonly reporter?: Pick<ErrorReporter, "record"> }): Promise<Response>;
}

/** Refusals and host failures must remain non-cacheable as well as successful replies. */
export const OWNER_RESPONSE_HEADERS: Readonly<Record<string, string>> = Object.freeze({ 'Cache-Control': 'no-store' });

/** Preserve the host JSON writer's bytes and content type, without adding a length header. */
export function jsonReply({ status, body, headers = {} }: { status: number; body: unknown; headers?: Record<string, string> }, _optional: Record<string, never> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

/** Resolve the trusted origin only when a request actually supplied an origin header. */
export function acceptsOwnerRequest({ raw, deps }: { raw: RawRouteInputContext; deps: { isJsonRequest(): boolean; siteOrigin(): string } }, _optional: Record<string, never> = {}): boolean {
  if (!deps.isJsonRequest() || raw.headers?.['sec-fetch-site'] === 'cross-site') return false;
  const origin = raw.headers?.origin;
  return !origin || origin === deps.siteOrigin();
}
