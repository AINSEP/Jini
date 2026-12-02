import type { ExternalMcpOAuthDisconnectRouteDeps } from './oauth-disconnect.js';
import { invalidServerAnswer, secretStoreAnswer } from './error-answers.js';

/** First matching host predicate wins; provider facts contain only safe operator copy. */
export function classifyExternalMcpOAuthError({ error, deps }: {
  error: unknown; deps: Omit<ExternalMcpOAuthDisconnectRouteDeps, 'disconnect'>;
}, _optional = {}): { status: number; body: unknown } | undefined {
  const candidate = { err: error };
  if (deps.isApiConnectionError(candidate)) {
    const { err } = candidate;
    return { status: err.code === 'access-denied' ? 403 : 400, body: { error: err.message, code: err.code } };
  }
  if (deps.isValidationError(candidate)) return invalidServerAnswer(candidate);
  if (deps.isReauthRequiredError(candidate)) {
    const { err } = candidate;
    return { status: 409, body: { error: err.message, code: err.code, details: { retryable: false, settingsLink: err.settingsLink } } };
  }
  if (deps.isSecretStoreUnconfiguredError(candidate)) return secretStoreAnswer(candidate);
  if (deps.isOAuthError(candidate)) {
    const { err } = candidate;
    return {
      // Network failures warrant retry; a provider refusal requires configuration changes.
      status: err.code === 'OAUTH_PROVIDER_UNREACHABLE' ? 502 : 400,
      body: { error: err.message, code: err.code, details: {
        retryable: err.retryable, operatorAction: err.operatorAction,
        ...(err.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: err.retryAfterSeconds }),
      } },
    };
  }
  return undefined;
}
