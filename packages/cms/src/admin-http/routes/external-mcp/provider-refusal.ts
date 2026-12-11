import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { mcpFailureCopy } from "./error-answers.js";
import { routeReply, type RouteReply } from "@jini-ai/core/contracts/server";

export function externalMcpProviderRefusal({ error }: { error: { code: string; message: string; retryable: boolean; operatorAction: string; retryAfterSeconds?: number } }, optional: { reporter?: Pick<ErrorReporter, "record"> | undefined; cause?: unknown } = {}): RouteReply {
  // 502 for "we could not reach them", 400 for "they refused us or we asked wrongly" — the two
  // demand different things of the operator (wait/check network vs. check configuration), and
  // collapsing them would tell someone behind a flaky network that their client id is wrong.
  const status = error.code === 'OAUTH_PROVIDER_UNREACHABLE' ? 502 : 400;
  // A 4xx carries the typed refusal's own operator copy and records nothing; an unreachable provider
  // (502) is an upstream failure, so it answers fixed copy with an incident reference.
  const reply = status === 502
    ? mcpFailureCopy({ failure: optional.cause ?? error, message: "Could not reach the sign-in provider. Check the connection or try again later." }, optional)
    : error.message;
  return routeReply({ status, body: { error: reply, code: error.code, details: { retryable: error.retryable, operatorAction: error.operatorAction,
    ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }),
  } } });
}

