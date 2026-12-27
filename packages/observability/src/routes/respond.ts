/** @file One route as data, with the answers every route shares. */
import { jsonResponse, readJsonBody, sameOriginRefusal, statusForError, type OriginContext, type ServerApiError } from '@jini-ai/core/contracts/server';
import { QUIET_REQUEST_HEADER } from '@jini-ai/core/contracts/observability';
import { redactErrorText } from '@jini-ai/core/redaction';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import type { ObservabilityRoute, ObservabilityRouteAccess } from '@jini-ai/core/contracts/observability-module';

/** Told about every failure a route answered with 500, under the id the answer carries. */
export type ObservabilityRouteFailure = (failure: { readonly error: unknown; readonly errorId: string }) => void;

export interface RouteDefinition {
  readonly id: string;
  readonly access: ObservabilityRouteAccess;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  /** Returns the 200 body; throws {@link RouteRefusal} for a request it will not serve. */
  readonly answer: (request: Request) => Promise<unknown>;
}

/** A request that cannot be served, with the text and code the caller is given. */
export class RouteRefusal extends Error {
  readonly status: number;
  /** What the caller is told: the code and text this refusal's author wrote. */
  readonly answer: ServerApiError;

  constructor({ status, code, message }: { status: number; code: string; message: string }, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
    this.answer = { code, message };
  }
}

function refusal({ status, error }: { status: number; error: ServerApiError }): Response {
  return jsonResponse({ status, body: { error } });
}

export function newErrorId(): string {
  return mintToolErrorId({
    randomHex: ({ bytes }) => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join(''),
  });
}

/** The store errors that mean the caller asked for something it cannot give. Exact codes: other
 * codes that say "invalid" are the server's own settings or data, and are answered as failures. */
const BAD_QUERY_CODES: ReadonlySet<string> = new Set(['observability_invalid_query', 'sqlite_trace_invalid_timing_query']);

/** Jini's own typed errors have lower-case codes; a driver's or the system's are upper-case. */
function typedCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]*$/.test(code) ? code : undefined;
}

function failureAnswer({ error, route, onError }: { error: unknown; route: RouteDefinition; onError: ObservabilityRouteFailure | undefined }): Response {
  if (error instanceof RouteRefusal) return refusal({ status: error.status, error: { ...error.answer, message: redactErrorText({ text: error.answer.message }) } });
  const code = typedCode(error);
  const message = error instanceof Error && code !== undefined ? redactErrorText({ text: error.message }) : `The observability route '${route.id}' failed.`;
  // A store that refuses a value it was asked for (a limit over its own maximum) is the caller's to fix.
  if (code !== undefined && BAD_QUERY_CODES.has(code)) return refusal({ status: 400, error: { code, message } });
  const errorId = newErrorId();
  try { onError?.({ error, errorId }); } catch { /* A failing reporter cannot replace the answer. */ }
  return refusal({ status: 500, error: { code: code ?? 'INTERNAL_ERROR', message: `${message} (error ${errorId})`, requestId: errorId } });
}

export type RouteAuthorizer = (input: { request: Request; access: ObservabilityRouteAccess }) => boolean | Promise<boolean>;

export interface RoutePolicy {
  readonly authorize: RouteAuthorizer;
  readonly onError?: ObservabilityRouteFailure | undefined;
  /** Checked on every POST, before its body is read. */
  readonly origin?: OriginContext | undefined;
}

export function toRoute(definition: RouteDefinition, { onError, origin, authorize }: RoutePolicy): ObservabilityRoute {
  const { id, access, method, path, answer } = definition;
  return {
    id, access, method, path,
    handler: async ({ request }) => {
      try {
        // Require an explicit allow so an accidentally empty decision stays private.
        if (await authorize({ request, access }) !== true) {
          return refusal({ status: 403, error: { code: 'OBSERVABILITY_FORBIDDEN', message: 'Observability access denied.' } });
        }
        const refused = method === 'POST' && origin !== undefined ? sameOriginRefusal({ request, origin }) : undefined;
        if (refused) return refused;
        // A page reads and posts to the ingress all day; a fast, successful one is not worth a row of its own.
        const headers: Record<string, string> = access === 'write' ? {} : { [QUIET_REQUEST_HEADER]: '1' };
        return jsonResponse({ status: 200, body: await answer(request) }, { headers });
      } catch (error) {
        return failureAnswer({ error, route: definition, onError });
      }
    },
  };
}

/** The body of a POST. JSON only: another site's page cannot send that type without the server
 * agreeing first, so a signed-in browser cannot be made to clear or add records from elsewhere. */
export async function jsonBody({ request, maxBytes }: { request: Request; maxBytes: number }): Promise<unknown> {
  const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') {
    throw new RouteRefusal({ status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send the body with Content-Type: application/json.' });
  }
  const body = await readJsonBody({ request }, { maxBytes });
  if (body.ok) return body.value;
  const { code, message } = body.error;
  throw new RouteRefusal({ status: statusForError({ error: body.error }), code, message });
}
