import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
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
    return connectionRefusal({ err }, { reporter });
  }
  if (deps.isValidationError(candidate)) return invalidServerAnswer(candidate, { reporter });
  if (deps.isReauthRequiredError(candidate)) {
    const { err } = candidate;
    const copy = mcpFailureCopy({ failure: err, message: "Sign in to this connection again in settings." }, { reporter });
    return { status: 409, body: { error: copy, code: err.code, details: { retryable: false, settingsLink: err.settingsLink } } };
  }
  if (deps.isSecretStoreUnconfiguredError(candidate)) return secretStoreAnswer(candidate, { reporter });
  if (deps.isOAuthError(candidate)) {
    const { err } = candidate;
    const reply = externalMcpProviderRefusal({ error: { code: err.code, message: "", retryable: err.retryable, operatorAction: err.operatorAction,
      ...(err.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: err.retryAfterSeconds }),
    } }, { reporter, cause: err });
    return { status: reply.status, body: reply.body };
  }
  return undefined;
}

function connectionRefusal({ err }: { err: { code: string } },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): { status: number; body: { error: string; code: string } } {
  const denied = err.code === "access-denied";
  const message = denied ? "Owner access required." : "Check the connection settings before trying again.";
  const copy = mcpFailureCopy({ failure: err, message }, { reporter });
  return { status: denied ? 403 : 400, body: { error: copy, code: err.code } };
}
