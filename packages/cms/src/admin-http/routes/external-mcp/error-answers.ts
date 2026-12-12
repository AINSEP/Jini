import { hostRefusalMessage } from "../../../refusal-message.js";
import { recordFailureOutcome, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ExternalMcpFieldError } from './shared.js';

/** The same invalid-field envelope for save, connect, poll and disconnect. */
export function invalidServerAnswer({ err }: { err: ExternalMcpFieldError }, _optional: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: { error: string; code: string; details: { field: string } } } {
  return { status: 400, body: { error: hostRefusalMessage({ refusal: err }), code: 'INVALID_MCP_SERVER', details: { field: err.field } } };
}

/**
 * Same status and code `routes/external-mcp/put.ts` already answers with for this class, so an
 * admin client has one contract to handle rather than two. It matters here because the routes
 * that still surface it — connect and the callback, which must OPEN the blob to authenticate to
 * the token endpoint — otherwise fall through to a bare 500 "internal error", which tells an
 * operator whose site key has rotated nothing about the one thing they can act on.
 */
export function secretStoreAnswer({ err }: { err: { message: string } }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: { error: string; code: string } } {
  const code = 'SECRET_STORE_UNCONFIGURED';
  const copy = mcpFailureCopy({ failure: err, message: hostRefusalMessage({ refusal: err }), code }, { reporter });
  return { status: 503, body: { error: copy, code } };
}

export function mcpFailureCopy({ failure, message, code }: { failure: unknown; message: string; code?: string },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): string {
  return recordFailureOutcome({ error: failure, message, ...(code === undefined ? {} : { code }), operation: "mcp.connection", step: "Manage external connection" }, { reporter }).copy;
}
