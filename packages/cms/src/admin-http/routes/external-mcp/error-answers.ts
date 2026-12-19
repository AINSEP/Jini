import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { clientFacingRefusalBody, type ClientFacingRefusalBody } from "../../../core/client-facing-refusal.js";
import type { ExternalMcpFieldError } from './shared.js';

/** The same invalid-field envelope for save, connect, poll and disconnect. */
export function invalidServerAnswer({ err }: { err: ExternalMcpFieldError }, _optional: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: ClientFacingRefusalBody } {
  const refusal = new ClientFacingError({ apiError: { code: 'INVALID_MCP_SERVER', message: err.message } });
  return { status: 400, body: clientFacingRefusalBody({ refusal }, { details: { field: err.field } }) };
}

/**
 * Same status and code `routes/external-mcp/put.ts` already answers with for this class, so an
 * admin client has one contract to handle rather than two. It matters here because the routes
 * that still surface it — connect and the callback, which must OPEN the blob to authenticate to
 * the token endpoint — otherwise fall through to a bare 500 "internal error", which tells an
 * operator whose site key has rotated nothing about the one thing they can act on.
 */
export function secretStoreAnswer({ err }: { err: { message: string } }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: { error: string; code: string } } {
  return { status: 503, body: { error: mcpFailureCopy({ failure: err, message: "Set up or restore the site key before reconnecting." }, { reporter }), code: 'SECRET_STORE_UNCONFIGURED' } };
}

export function mcpFailureCopy({ failure, message }: { failure: unknown; message: string },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): string {
  return recordFailureCopy({ error: failure, message, operation: "mcp.connection", step: "Manage external connection" }, { reporter });
}
