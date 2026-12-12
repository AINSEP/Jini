import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { clientFacingRefusalBody, type ClientFacingRefusalBody } from "../../../core/client-facing-refusal.js";
import { externalMcpProviderRefusal } from "./provider-refusal.js";
import type { ExternalMcpOAuthDisconnectRouteDeps } from './oauth-disconnect.js';
import { invalidServerAnswer, secretStoreAnswer, mcpFailureCopy } from './error-answers.js';

/** First matching host predicate wins; provider facts contain only safe operator copy. */
export function classifyExternalMcpOAuthError({ error, deps }: {
  error: unknown; deps: Omit<ExternalMcpOAuthDisconnectRouteDeps, 'disconnect'>;
}, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: unknown } | undefined {
  const candidate = { err: error };
  if (deps.isApiConnectionError(candidate)) {
    const { err } = candidate;
    return connectionRefusal({ refusal: new ClientFacingError({ apiError: { code: err.code, message: err.message } }) });
  }
  if (deps.isValidationError(candidate)) return invalidServerAnswer(candidate, { reporter });
  if (deps.isReauthRequiredError(candidate)) {
    const { err } = candidate;
    const refusal = new ClientFacingError({ apiError: { code: err.code, message: err.message } });
    return { status: 409, body: clientFacingRefusalBody({ refusal }, { details: { retryable: false, settingsLink: err.settingsLink } }) };
  }
  if (deps.isSecretStoreUnconfiguredError(candidate)) return secretStoreAnswer(candidate, { reporter });
  if (deps.isOAuthError(candidate)) {
    const { err } = candidate;
    const refusal = new ClientFacingError({ apiError: { code: err.code, message: err.message, details: { retryable: err.retryable, operatorAction: err.operatorAction,
      ...(err.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: err.retryAfterSeconds }),
    } } });
    const reply = externalMcpProviderRefusal({ refusal }, { reporter, cause: err });
    return { status: reply.status, body: reply.body };
  }
  return undefined;
}

/** A typed connection refusal: 4xx, its own caller-safe message, nothing recorded. */
function connectionRefusal({ refusal }: { refusal: ClientFacingError }): { status: number; body: ClientFacingRefusalBody } {
  return { status: refusal.apiError.code === "access-denied" ? 403 : 400, body: clientFacingRefusalBody({ refusal }) };
}
