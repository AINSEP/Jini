import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { mcpFailureCopy } from "./error-answers.js";
import { routeReply, type ClientFacingError, type RouteReply } from "@jini-ai/core/contracts/server";
import { clientFacingRefusalBody } from "../../../core/client-facing-refusal.js";

/**
 * Answers a typed provider refusal from its carrier: `apiError.code` picks the status and
 * `apiError.details` (retryable, operatorAction, optional retryAfterSeconds) is sent as-is.
 */
export function externalMcpProviderRefusal({ refusal }: { refusal: ClientFacingError }, optional: { reporter?: Pick<ErrorReporter, "record"> | undefined; cause?: unknown } = {}): RouteReply {
  const { code, details } = refusal.apiError;
  // 502 for "we could not reach them", 400 for "they refused us or we asked wrongly" — the two
  // demand different things of the operator (wait/check network vs. check configuration), and
  // collapsing them would tell someone behind a flaky network that their client id is wrong.
  if (code !== 'OAUTH_PROVIDER_UNREACHABLE') {
    // A 4xx carries the typed refusal's own operator copy and records nothing.
    return routeReply({ status: 400, body: clientFacingRefusalBody({ refusal }, { details }) });
  }
  // An unreachable provider (502) is an upstream failure, so it answers fixed copy with an incident reference.
  const copy = mcpFailureCopy({ failure: optional.cause ?? refusal, message: "Could not reach the sign-in provider. Check the connection or try again later." }, optional);
  return routeReply({ status: 502, body: { error: copy, code, details } });
}
