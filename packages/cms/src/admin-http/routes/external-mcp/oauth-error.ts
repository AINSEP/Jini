import { hostRefusalMessage } from "../../../refusal-message.js";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { externalMcpProviderRefusal } from "./provider-refusal.js";
import type { ExternalMcpOAuthDisconnectRouteDeps } from './oauth-disconnect.js';
import { invalidServerAnswer, secretStoreAnswer } from './error-answers.js';

/** First matching host predicate wins; provider facts contain only safe operator copy. */
export function classifyExternalMcpOAuthError({ error, deps }: {
  error: unknown; deps: Omit<ExternalMcpOAuthDisconnectRouteDeps, 'disconnect'>;
}, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: unknown } | undefined {
  const candidate = { err: error };
  if (deps.isApiConnectionError(candidate)) {
    const { err } = candidate;
    return connectionRefusal({ err });
  }
  if (deps.isValidationError(candidate)) return invalidServerAnswer(candidate, { reporter });
  if (deps.isReauthRequiredError(candidate)) {
    const { err } = candidate;
    return { status: 409, body: { error: hostRefusalMessage({ refusal: err }), code: err.code, details: { retryable: false, settingsLink: err.settingsLink } } };
  }
  if (deps.isSecretStoreUnconfiguredError(candidate)) return secretStoreAnswer(candidate, { reporter });
  if (deps.isOAuthError(candidate)) {
    const { err } = candidate;
    const reply = externalMcpProviderRefusal({ error: { code: err.code, message: hostRefusalMessage({ refusal: err }), retryable: err.retryable, operatorAction: err.operatorAction,
      ...(err.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: err.retryAfterSeconds }),
    } }, { reporter, cause: err });
    return { status: reply.status, body: reply.body };
  }
  return undefined;
}

/** A typed connection refusal: 4xx, its own caller-safe message, nothing recorded. */
function connectionRefusal({ err }: { err: { code: string; message: string } }): { status: number; body: { error: string; code: string } } {
  return { status: err.code === "access-denied" ? 403 : 400, body: { error: hostRefusalMessage({ refusal: err }), code: err.code } };
}
