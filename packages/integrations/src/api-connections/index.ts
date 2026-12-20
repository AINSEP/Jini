/**
 * @file Public entry `@jini-ai/integrations/api-connections`: plugin-declared OAuth connections
 * (sign-in, status, reconnect, staged account switch, disconnect/revoke, access tokens).
 */
export { parseApiConnectionDescriptor, type ApiConnectionCallbackFieldRules } from './descriptor.js';
export { createApiConnectionService, type ApiConnectionService } from './service.js';
export { deriveApiConnectionKey, createApiConnectionGenerationReader } from './keys.js';
export { waitForHostedSignIn, createSignInHandoffs, type SignInHandoffs } from './hosted-sign-in.js';
export { ApiConnectionError, type ApiConnectionErrorCode } from './errors.js';
export type { ApiConnectionClientKind, ApiConnectionServiceDeps } from './deps.js';
export type { ApiConnectionOAuthCapabilities } from './oauth-capabilities.js';
export type { ApiConnectionHooks, ApiConnectionRecordStore, ApiConnectionTokenStore } from './ports.js';
export type { StartApiConnectionResult } from './authorization.js';
export type { CompletedAuthorization } from './finish-authorization.js';
export type { ApiConnectionStatusView } from './status.js';
export type { ApiConnectionDisconnectResult, ApiConnectionRemoteRevocation, ApiConnectionSwitchResult } from './account-actions.js';
export { disconnectApiConnection } from './account-actions.js';
export type { ApiConnectionDisconnectDeps } from './account-actions.js';
export type { ApiConnectionAccessTokens } from './access-token.js';
export { assertSharedOAuthCompatibility, createSharedOAuthConsumer } from './shared.js';
export type { SharedOAuthConnection, SharedOAuthConsumerDeps, SharedOAuthConsumerTarget, SharedOAuthIdentity } from './shared.js';
export type {
  ApiConnectionAccount, ApiConnectionAttempt, ApiConnectionBoundedField, ApiConnectionDescriptor,
  ApiConnectionIntent, ApiConnectionRecord, ApiConnectionRevocationFailure, ApiConnectionStagedSwitch, ApiConnectionStatus,
} from './types.js';
export { createVaultOAuthTokenStore } from './token-store/vault-token-store.js';
export { parseOAuthTokenVaultMeta } from './token-store/record.js';

export {
  asApiConnectionHooksModule, checkApiConnectionClientNamespace, parseApiConnectionsFile,
  type ApiConnectionClientConfig, type ApiConnectionDeclaration, type ApiConnectionHooksModule,
} from './declarations.js';
export {
  ConnectionBudgetExceededError, createConnectionBudgets, HOST_BUDGET_MAXIMUM, parseConnectionBudgets,
  type ConnectionBudget, type ConnectionBudgetLimiter, type ConnectionBudgetLimiterProfile,
  type ConnectionBudgetScope, type ConnectionBudgetTarget, type CreateConnectionBudgetLimiter,
} from './budgets.js';
export type {
  ApiConnectionRuntime, DeclaredApiConnection, ApiConnectionHttpOptions, PluginHttp,
  ApiConnectionHostRecordStore, ApiConnectionHostStorage, ApiConnectionByoCredential,
  ApiConnectionByoRefusal, ApiConnectionByoCredentials, ApiConnectionSharedIssuingContext,
  ApiConnectionSharedStorage, ApiConnectionPreparedSignIn, ApiConnectionSharedConnections,
  ApiConnectionSharedFactoryInput, ApiConnectionHostPorts,
} from './host-ports.js';
export { byoClientLabel, resolveByoClient, type ByoClient } from './byo-client.js';
export { createConnectionHookHttp, CONNECTION_HOOK_UNDECLARED_ORIGIN_MESSAGE } from './hook-http.js';
export type {
  ApiConnectionSignInAttempt, ApiConnectionCallbackKey, ApiConnectionCallbackInbox, ApiConnectionStartLoopback,
  ApiConnectionHostMessages, ApiConnectionRuntimeHostDeps, ApiConnectionRuntimeHostOptions,
  ApiConnectionSignInLink, ApiConnectionConnectMessages,
} from './host-ports.js';
export { createApiConnectionHost, type ApiConnectionHost } from './host.js';
export { startApiConnectionSignIn, runApiConnectionConnect, type ApiConnectionConnectDeps, type ApiConnectionSignInStart } from './connect.js';

// Archive adapters use the same codec as live token reads and writes.
export { buildTokenPayload, parseTokenPayload } from './token-store/record.js';

export type { GrantKey, IssuanceV2, GrantVersion, GrantCutover, IssuanceSource, LegacyIssuance, LegacyDynamicIssuance, LegacyStaticIssuance, GrantFence, GrantRevision, GrantState, GrantRead, GrantWrite } from './issuance.js';

export { createHostedGrantFence, type HostedGrantWriter, type StoredGrant, type GrantReadDiagnostic } from "./hosted-mcp/oauth-row-writes.js";
export {
  createTransactionalHostedGrantWriter, type HostedGrantSnapshot, type HostedGrantTransactions,
} from './hosted-mcp/transactional-grant-writer.js';
export { migrateGrant, type GrantMigrationDeps } from './hosted-mcp/migrate-grant.js';
export { refreshSealedOAuthGrant, type SealedGrantRefreshDeps } from './shared-owner.js';
