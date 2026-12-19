/** Node identity services and adapters; host wiring stays outside this package. */
// Hosts compose concrete repositories and inject their dependency bags. Exporting database-specific
// composition here would put one host's handle and schema in every consumer's dependency closure.
export * from "./auth-service.js";
export * from "../core/authorize.js";
export * from "./grant-service.js";
export * from "./admin-crud-service.js";
export * from "./seed.js";
export * from "./repo.memory.js";
export * from "./repo.memory-transactions.js";
export * from "./password-policy.js";
export * from "./hasher.js";
export * from "./username.js";
export * from "./permission-migrations.js";
export { identityAgentToolCatalog, type IdentityAgentToolDefinition } from "./agent-tools.js";
export { parseIdentityToolInput, type IdentityToolInputResult } from "./agent-tool-input.js";

export { NodeSessionTokens } from "./session-tokens.js";
export * from "./auth-challenge.js";

export { buildIdentityRegistrations, identityDerivedRisk, type IdentityToolDeps } from "./agent-tool-registrations.js";

export { resolveOwnerResetTarget, issueRecoveryCodes, recoverOwner, resetOwnerPassword, type RecoveryCodeStore, type OwnerRecoveryDeps } from './recovery-codes.js';
export { readHiddenPassword, ownerResetPassword } from './owner-reset-input.js';
export * from './mfa/ports.js';
export * from './mfa/service.js';
export * from './mfa/totp-adapter.js';
export * from './mfa/secret-adapter.js';

export * from './mfa/passkey-ports.js';
export * from './mfa/passkey-service.js';
export * from './mfa/passkey-adapter.js';

export { parseLoginProviders } from './login-providers.js';
export { MemberLoginError, type MemberLoginOutcomeCode, type VerifiedLoginIdentity } from './login-types.js';
export { decideMemberLogin, type LinkDecision, type LoginLinkMember } from './link-policy.js';
export type {
  LoginProvider,
  LoginProviderPreset,
  AuthServiceDeps,
  MfaScope,
  MfaFactor,
  MfaPending,
  MfaStore,
} from "@jini-ai/core/contracts/site/user-management-server";

export { defaultUserManagementMessages, type UserManagementMessages } from "./messages.js";
