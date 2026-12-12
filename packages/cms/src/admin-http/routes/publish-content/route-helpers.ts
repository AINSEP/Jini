import { refusalMessage } from "../../../refusal-message.js";
import { markRouteErrorAnswer } from "@jini-ai/core/contracts/server";
import { recordFailureOutcome, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

/** The status-and-body pair a refusal or a mapped error answers with. */
export interface RouteRefusal {
  status: number;
  body: Record<string, unknown>;
}

/**
 * A typed store/transport error class and the status/code it answers with.
 * Matched messages reach callers and must be caller-safe, with no filesystem paths, SQL, secrets or hostnames.
 */
export type MappedErrorClass = readonly [errorClass: abstract new (...args: never[]) => Error, status: number, code: string];

/** Map known refusals and record server-side failures at the peer boundary. */
export function knownMappedErrorResponse({ err, table }: { err: unknown; table: readonly MappedErrorClass[] }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): RouteRefusal | undefined {
  for (const [errorClass, status, code] of table) {
    if (!(err instanceof errorClass)) continue;
    if (status < 500) return { status, body: { error: refusalMessage({ err, type: errorClass }), code } };
    // A handshake error can quote an upstream response or a network exception.
    const callerCopy = code === "PUBLISH_TRUST_HANDSHAKE_FAILED"
      ? { message: "Could not confirm publishing access with the destination. Check the connection on both sites." }
      : { message: err.message, code };
    const failure = recordFailureOutcome({ error: err, ...callerCopy, operation: "publish.peer", step: "Contact publishing destination" }, { reporter });
    return markRouteErrorAnswer({ answer: { status, body: { error: failure.copy, code } }, failure });
  }
  return undefined;
}

/**
 * Maps a typed error to its status and `{error, code}` body.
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
