import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { clientFacingRefusalBody } from "../../../core/client-facing-refusal.js";

/** The status-and-body pair a refusal or a mapped error answers with. */
export interface RouteRefusal {
  status: number;
  body: Record<string, unknown>;
}

/** A typed store/transport error class and the status/code it answers with. */
export type MappedErrorClass = readonly [errorClass: abstract new (...args: never[]) => Error, status: number, code: string];

const PEER_FAILURE_COPY: ReadonlyMap<string, string> = new Map([
  ["PEER_NOT_FOUND", "The destination is no longer connected. Choose a connected site."],
  ["PUBLISH_TRUST_HANDSHAKE_FAILED", "Could not confirm publishing access with the destination. Check the connection on both sites."],
  ["PEER_CREDENTIAL_MISSING", "Reconnect the destination to restore its publishing credential."],
  ["SECRET_STORE_UNCONFIGURED", "Set up or restore the site key before reconnecting the destination."],
]);

/** A 4xx keeps the typed error's own message and records nothing; a 5xx (an upstream or peer failure) answers fixed copy and an incident reference. */
export function knownMappedErrorResponse({ err, table }: { err: unknown; table: readonly MappedErrorClass[] }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): RouteRefusal | undefined {
  for (const [errorClass, status, code] of table) {
    if (!(err instanceof errorClass)) continue;
    if (status < 500) return { status, body: { ...clientFacingRefusalBody({ refusal: new ClientFacingError({ apiError: { code, message: err.message } }) }) } };
    const message = PEER_FAILURE_COPY.get(code) ?? "Could not complete the publishing request. Check the publishing status before trying again.";
    const copy = recordFailureCopy({ error: err, message, operation: "publish.peer", step: "Contact publishing destination" }, { reporter });
    return { status, body: { error: copy, code } };
  }
  return undefined;
}

/**
 * Maps a typed error to its status and `{error, code}` body: a 4xx keeps the typed error's own message, a 5xx uses fixed copy.
 * Anything not in `table` is a 500 with fixed text: a raw driver error's message is never echoed.
 * @complexity O(t) in the table length.
 */
export function mappedErrorResponse({ err, table, incident, operation, method, route, discloseDetails }: {
  err: unknown; table: readonly MappedErrorClass[];
  incident: (error: unknown, options: { operation: string; method?: string | undefined; route?: string | undefined; discloseDetails?: boolean | undefined; message?: string | undefined }) => RouteRefusal;
  operation: string; method?: string | undefined; route?: string | undefined; discloseDetails?: boolean | undefined;
}, { message, reporter }: { message?: string; reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): RouteRefusal {
  const known = knownMappedErrorResponse({ err, table }, { reporter });
  if (known) return known;
  return incident(err, { operation, message, method, route, discloseDetails });
}

/** Runs inside the caller's original catch boundary; existing refusals keep their identity. */
export async function mapRouteErrors<T>(
  { work, classify }: { work: () => Promise<T>; classify: (required: { error: unknown }) => RouteRefusal | undefined },
  _optional: Record<string, never> = {},
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RouteRefusalError) throw error;
    const refusal = classify({ error });
    if (refusal) throw new RouteRefusalError(refusal);
    throw error;
  }
}

export function createMappedErrorResponse(required: Pick<Parameters<typeof mappedErrorResponse>[0], 'incident' | 'operation'>, _optional = {}) {
  return (input: Omit<Parameters<typeof mappedErrorResponse>[0], 'incident' | 'operation'>, optional: Parameters<typeof mappedErrorResponse>[1] = {}): RouteRefusal => mappedErrorResponse({ ...input, ...required }, optional);
}
