/**
 * @file Public surface (barrel) for the `settings` library.
 *
 * A module's public contract is its `index.ts` — deep imports from outside
 * this directory should go through here.
 *
 * A host's `repo.sqlite.ts` adapter and any one-time brownfield migration of a
 * host's own legacy pre-ledger settings table are NOT part of this package —
 * a fresh host has no legacy data to migrate, and a SQLite adapter names a
 * host's own database schema. Both stay host-side, composed against the
 * `SettingsRepoPort` this barrel exports.
 *
 * The settings ledger and the owner-scoped JSON settings store have separate ports.
 * Use the optional SQLite entry for the owner-scoped store and configure any
 * legacy table migration in host composition.
 */

export {
  SCOPE_BIT,
  type SettingScope,
  type SettingOwnerKind,
  type DefinitionStatus,
  type ValueState,
  type RevisionEntityKind,
  type RevisionOp,
  type SettingValueSchema,
  type SettingDefinitionRecord,
  type SettingValueRecord,
  type SettingRevisionRecord,
  type SettingScopeContext,
} from "./types.js";

export {
  DefinitionInvalidError,
  ScopeNotAllowedError,
  SecretNotSupportedError,
  ValueValidationFailedError,
  SettingsRevisionConflictError,
  RenameRetypeConflictError,
  AliasDepthExceededError,
  DefinitionTombstonedError,
  DefinitionNotFoundError,
  PurgeRequiredError,
  ForbiddenError,
  PrincipalNotFoundError,
} from "./errors.js";

export type { SettingsRepoPort } from "./ports.js";

export { InMemorySettingsRepo } from "./repo.memory.js";

export {
  type DefinitionInput,
  type SettingCoercer,
  validateDefinitionInput,
  validateValueAgainstSchema,
  invalidateDefinitionNamespaceCache,
  invalidateWorkspaceSettingsCache,
  resolveDefinitionRaw,
  resolveDefinition,
  type ResolvedSetting,
  getEffective,
  type GetEffectivePort,
} from "./settings.js";

export { type AuthorizeFn, type SettingsWriteServiceDeps, deriveRequiredPermission, type RegisterDefinitionsRequired, registerDefinitions } from "./write-service.js";
export { type SetValueRequired, set, type ClearValueRequired, clear } from "./write-values.js";
export { type SettingsValueWriteOptions } from "./write-value-revisions.js";
export { type ResetNamespaceRequired, resetNamespace } from "./write-reset.js";
export { listNamespaceResetKeys } from "./reset-keys.js";
export { type RenameDefinitionRequired, renameDefinition } from "./write-definition-rename.js";
export { type RetypeDefinitionRequired, retypeDefinition } from "./write-definition-retype.js";
export { type ReconcileDefinitionDefaultRequired, reconcileDefinitionDefault, type DeprecateDefinitionRequired, deprecateDefinition, type TombstoneDefinitionRequired, tombstoneDefinition } from "./write-definition-status.js";

export {
  type PurgeServiceDeps,
  type PurgeTenantSettingsRequired,
  purgeTenantSettings,
} from "./purge-service.js";

export {
  type ChangeFeedViewer,
  isRevisionVisibleTo,
  type ChangeFeedBatch,
  collectChangedNamespaces,
} from "./change-feed.js";

export {
  type SettingsResumePoint, resolveSettingsResumePoint, latestVisibleSettingsSeq, buildSettingsResumeFrame,
  advanceSettingsCursor, settingsStreamHeaders,
} from "./change-stream.js";
export { type SettingsWriteFence, touchesProtectedNamespaces, settingsWriteFenceRefusal } from "./protected-namespaces.js";
export { SETTINGS_HTTP_ERRORS, SETTINGS_UNAVAILABLE_MESSAGE } from "./http-errors.js";

export {
  type DefinitionOpRequestItem,
  type DefinitionOpContext,
  type DefinitionOpHandler,
  NON_REGISTER_DEFINITION_OP_NAMES,
  type NonRegisterDefinitionOp,
  parseNonRegisterDefinitionOp,
  NON_REGISTER_DEFINITION_OPS,
} from "./definitions-dispatch.js";

export {
  type SettingDefinitionSpec,
  type EnsureSettingDefinitionsDeps,
  type EnsureSettingDefinitionsInput,
  type EnsureSettingDefinitionsPort,
  ensureSettingDefinitions,
} from "./ensure-definitions.js";

export {
  INSTRUCTIONS_NAMESPACE,
  NOTIFICATIONS_NAMESPACE,
  PRIVACY_NAMESPACE,
  APPEARANCE_NAMESPACE,
  LANGUAGE_NAMESPACE,
  type EnsureSettingsUiTabDefinitionsInput,
  ensureSettingsUiTabDefinitions,
} from "./ui-tab-definitions.js";

export {
  AGENT_BEHAVIOR_NAMESPACE, AGENT_BEHAVIOR_SWITCHES, readAgentBehaviorSettings,
  type AgentBehaviorKey, type AgentBehaviorSettings,
} from "./agent-behavior.js";

export {
  type AgentWritablePreference,
  AGENT_PREFERENCE_WRITE_SCOPE,
  AGENT_WRITABLE_PREFERENCES,
  AGENT_WRITABLE_PREFERENCE_IDS,
  resolveAgentWritablePreference,
  AGENT_PREFERENCE_REQUIRED_SCOPE_BIT,
} from "./agent-writable-preferences.js";

/** The agent-tool catalog for this domain. */
export {
  getSettingsAgentToolCatalog,
} from "./agent-tools.js";

/**
 * The agent-tool wiring for this domain.
 *
 * `SettingsToolDeps` is declared structurally rather than derived from any host's request-scoped
 * dependency bag, which is what lets a host satisfy it by passing whatever object it already has —
 * the shape is the contract, so no host type needs to be named here.
 */
export {
  buildSettingsRegistrations,
  settingsDerivedRisk,
  type SettingsToolDeps,
} from "./tool-registrations.js";

/** The settings-dialog chrome copy (23 generic tab labels/subtitles), shared across every host. */
export { SETTINGS_DIALOG_DICTIONARIES, translateSettingsDialog } from "./dictionaries/index.js";
export { AGENT_WRITE_CONFIRMATION_SETTINGS, AGENT_WRITE_DENIED_SETTINGS, findAgentWriteRule, type AgentSettingWriteRule } from "./agent-write-denylist.js";
export type { SettingsWriteConfirmation, SettingsValueWriteToolId } from "./agent-value-write-tools.js";

export type { SettingsPrincipalLookupPort } from "./principal-lookup.js";

export type {
  Authorize, SettingsPermissions, SettingsService,
  EffectiveSettingRow, RawSetting, TargetWorkspaceResolution, UserLayerReadTarget,
} from "./route-policy.js";
export { resolveTargetWorkspaceId, resolveUserLayerReadTarget, settingsWritePermission } from "./route-policy.js";
export { applyDefinitions, createCmsSettingsService, createCmsSettingsChangeFeed } from "./cms-adapter.js";
export { type FailClosedReadOptions, readEffectiveFailClosed, readUserLayerObject } from "./guarded-reads.js";

export type { DefinitionResult, SettingsChangeFeed } from "./cms-adapter.js";

export type { OwnerSettingsAccess, OwnerSettingsKey, OwnerSettingsScope, OwnerSettingsStore } from './owner-settings.js';

export {
  APPROVAL_CARDS_NAMESPACE, APPROVAL_CARD_SWITCHES, DEFAULT_APPROVAL_CARDS, readApprovalCardsSettings,
  type ApprovalCardCategory, type ApprovalCardsSettings, type ReadApprovalCards,
} from "./approval-cards.js";
