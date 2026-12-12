import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { classifyExternalMcpOAuthError } from "./oauth-error.js";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import type { ExternalMcpOAuthDisconnectEnvelope } from "@jini-ai/core/contracts/site/cms-external-mcp";

import {
  authorizeExternalMcp, externalMcpParam,
  type ExternalMcpCodedError, type ExternalMcpErrorPredicate, type ExternalMcpFieldError,
  type ExternalMcpRoutePrincipal,
} from "./shared.js";

/** A provider-side OAuth failure, as the host's OAuth client classifies it. */
export interface ExternalMcpProviderOAuthError extends ExternalMcpCodedError {
  retryable: boolean;
  operatorAction: string;
  retryAfterSeconds?: number | undefined;
}

/** A stored authorization that cannot be refreshed: the operator must sign in again from settings. */
export interface ExternalMcpReauthRequiredError extends ExternalMcpCodedError { settingsLink: string }

/** The deps this route reads: the host OAuth service's `disconnect` and the classifiers of its OAuth error ladder. */
export interface ExternalMcpOAuthDisconnectRouteDeps {
  disconnect: (required: { serverId: string }) => Promise<unknown>;
  isApiConnectionError: ExternalMcpErrorPredicate<ExternalMcpCodedError>;
  isValidationError: ExternalMcpErrorPredicate<ExternalMcpFieldError>;
  isReauthRequiredError: ExternalMcpErrorPredicate<ExternalMcpReauthRequiredError>;
  /** Matched messages reach callers and must be caller-safe, with no filesystem paths, SQL, secrets or hostnames. */
  isSecretStoreUnconfiguredError: ExternalMcpErrorPredicate<{ message: string }>;
  isOAuthError: ExternalMcpErrorPredicate<ExternalMcpProviderOAuthError>;
}

/**
 * `DELETE .../mcp-servers/:serverId/oauth` — drops the stored authorization.
 *
 * Clears the token and returns the connection to `disconnected`. It does NOT delete the row: the
 * operator's command, args and allowlist survive, so reconnecting is one click rather than a
 * re-entry. Deleting the server itself is the existing DELETE route's job.
 *
 * Its tools refuse from the next call, the same as DELETE — `external-mcp-revocation.ts`'s per-call
 * gate refuses a `disconnected` OAuth connection on every federated call. `restartRequired` stays
 * true because the running assistant still holds the open connection and lists the tools until it
 * restarts. Unlike DELETE, reconnecting makes them work again without a restart, once the row is
 * back to `connected`.
 *
 * Not rate-limited: it makes no outbound call, so the self-DoS the other two guard against does not
 * exist here.
 */
export const externalMcpOAuthDisconnectRoute = defineJsonRoute<{ serverId: string }, ExternalMcpOAuthDisconnectEnvelope, ExternalMcpOAuthDisconnectRouteDeps, ExternalMcpRoutePrincipal>({
  method: "delete",
  path: "/api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/oauth",
  parse: (raw) => ok({ value: { serverId: externalMcpParam({ params: raw.params, name: "serverId" }) } }),
  handle: async ({ input, deps, authorize }, { reporter } = {}) => {
    await authorizeExternalMcp({ authorize });
    try {
      await deps.disconnect({ serverId: input.serverId });
    } catch (err) {
      const reply = classifyExternalMcpOAuthError({ error: err, deps }, { reporter });
      if (reply) throw new RouteRefusalError(reply);
      throw err;
    }
    return ok({ value: { disconnected: true, restartRequired: true } });
  },
});
