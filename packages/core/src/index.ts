export { approvalArgumentKind, approvalArgumentLabel, approvalFieldLabel, approvalPathLabel, redactApprovalInput } from './approval-arguments.js';
export * from './token.js';
export {
  validateCommandPreview,
  undoTrashLabels,
  type CommandInverse,
  canonicalCommandInput,
  CommandInvocationError,
  type InvocationKey,
  type InvocationRetirement,
  type InvocationState,
  type CommandInvocationJournal,
  type DurableCommandJournal,
  type Actor,
  type Target,
  type Preview,
  type CommandCommit,
  type CommandJournal,
  type ReversibleCommand,
  type LifecycleTools,
} from './command-lifecycle.js';
export * from './tool-metadata.js';
export { ApprovalChangedError, type ApprovalPrecondition, type ApprovalPreconditionPort } from './approval-precondition.js';
export {
  askPersonalToolApproval, PERSONAL_TOOL_APPROVAL_TIMEOUT_MS,
  type PersonalToolAnnotations, type PersonalToolApprovalPort, type PersonalToolApprovalSupport, type PersonalToolBinding,
  type KnownFreeCallPort, type PersonalToolCall, type PersonalToolContext, type PersonalToolDecision, type PersonalToolResult,
} from './personal-tool-approval.js';
export { commandInputIssue, commandInputRecovery, commandIssueSummary, commandRecoveryText, commandValueAt, describeCommandInput, readCommandInputRecovery,
  type CommandInputIssue, type CommandInputRecovery } from './tool-command-contract.js';
export * from './pack.js';
export * from './bindings.js';
// Named (not `export *`) deliberately: `daemon.ts` also exports `AnyPack`/`RequiredTokenIds`/
// `MissingTokenIds`, which stay package-internal (see `composition.ts`'s module doc) — a wildcard
// re-export here would leak them onto this public entry point.
export type { Daemon, DaemonConfig, DaemonOptions } from './daemon.js';
export { createDaemon } from './daemon.js';
export type { PackDisposalFailure } from './pack-lifecycle.js';
export { disposePacks, registerPackTools } from './pack-lifecycle.js';
export { redactSecrets, redactCardNumbers, redactStandaloneCardNumbers, redactValue, redactSecretsWithCounts } from './redact.js';
export { redactSecretsInTurns, redactValueInTurns, type TurnedRedactionOptions } from './redaction-turns.js';
export * from './failure-record.js';
export {
  type SecretShapePattern,
  PEM_PATTERN_NAME,
  SECRET_SHAPE_PATTERNS,
  createPrivateKeyLineRedactor,
  AGENT_FAILURE_SECRET_SHAPE_RE,
  CREDENTIAL_FILE_DENY_SEGMENTS,
  LOCAL_OWNER_PROXY_MARKER_PREFIXES,
  LOCAL_OWNER_PROXY_MARKER_HEADERS,
} from './secret-shapes.js';
export {
  type SecretRedactionPattern,
  GENERATED_MARKER_RE,
  type SecretRedactionOptions,
  LABELED_SECRET_RE,
  OPAQUE_TOKEN_RE,
  NON_SECRET_TOKEN_RE,
} from './redaction-patterns.js';
export { formatErrorForLog } from './format-error-for-log.js';
export * from './user-facing-error.js';
export { onTeardown, runTeardownSteps, type TeardownHost, type TeardownStep } from './teardown.js';
export * from './api-token-auth.js';
export * from './origin-validation.js';
export * from './principal.js';
export * from './surface-exchanges.js';
export type * from './contracts/cards.js';
export type * from './contracts/model.js';
export * from './contracts/table.js';
export type {
  AuthorizationDecision,
  RunRef,
  SurfaceEmission,
  ApprovalCardReceipt,
  SurfaceEmitter,
  ToolAuthorizationContext,
  ToolDescriptor,
  ToolExecutionContext,
  ToolExecutionOptions,
  ToolApprovalDecision,
  ToolHandler,
  ToolOutputMismatchDiagnostic,
  ToolOutputMismatchReporter,
  ToolOutputValidator,
  ToolPolicy,
  ToolRegistration,
  ToolRegistry,
} from './tool-registry.js';
export {
  createToolRegistrationScope,
  toolRegistryRevision,
  createToolRegistry,
  isReadOnlyTool,
  toolDiscoveryMetadata,
  ToolInputError,
} from './tool-registry.js';
export * from './tool-exposure.js';

export * from './gated-mutations.js';
export * from './model-facing-tool-errors.js';
export * from './host-read-vocabulary.js';
export { createContributionRegistry } from './contribution-registry.js';
export type { ContributionRegistry, ToolContributor, DerivedToolContributor, ToolContributions } from './contribution-registry.js';
export * from './provider-registry.js';
export * from './provider-entry.js';
export { assertSharedRender, runProviderEntryConformance, type ProviderEntryConformance } from './provider-entry/testkit.js';
export * from './object-store.js';
export * from './naming.js';

export type { AgentToolSideEffect, AgentToolActorClassRule, AgentToolDefinition, ToolSpendQuote, ToolSpendRequest, ToolSpendDecision, ToolSpendApproval, ToolSpendGate, ToolSpendAuthorization, ToolActionCall, ToolActionGate } from './agent-tools.js';
export { checkToolDescription, defineTool } from './tool-description.js';
export { arg } from './tool-arguments.js';
export { classifyToolCallApproval } from './tool-call-approval.js';
export { TRASH_BIN_NAMES } from './trash-bin-names.js';

export * from "./registration-kit.js";
export {
  createApprovalProposalStore, createPreparedBatchHandler, type ApprovalSchedulerPort,
  AGENT_SELF_APPROVAL_DISABLED, APPROVAL_SELF_RESPONSE, type ApprovalResponseAudit,
  APPROVAL_WAIT_TIMEOUT_MS, snapshotAccessApproval, resolveApproval, createApprovalHandler,
  expandBatchContexts, createBatchApprovalHandler, applyApprovalPolicy,
  type AccessApprovalResource, type AccessApprovalDescription, type ApprovalPlan, type ApprovalAnswer,
  type RememberedApprovalPort, type ApprovalContextPort, type ApprovalSteps,
  declinedConfirmationResult,
} from "./approval.js";
export * from './target-scope.js';

export * from "./native-regexp.js";

export {
  ForbiddenError as ToolPermissionDeniedError,
  requireToolPermission,
  adaptLegacyAuthorize,
  type LegacyToolAuthorizeFn,
  type AuthorizationPort as ToolPermissionAuthorizationPort,
  type AuthorizationRequired as ToolPermissionAuthorizationRequired,
  type AuthorizationOptional as ToolPermissionAuthorizationOptional,
  type RequireToolPermissionRequired,
  type RequireToolPermissionOptional,
} from "./tool-permissions.js";

export { evaluateFeatureFlag, type FeatureFlagDecision } from './feature-flags.js';
export { normalizeToolInput, ToolInputNormalizationError, type NormalizedToolInput, type ToolInputNormalizer } from './tool-input-normalization.js';
export { decodeToolInputObject, unwrapToolInputEnvelope } from './tool-input-envelope.js';
export {
  dispatchByIdPresence,
  renameInputSelector,
  renameInputSelectors,
  renameSchemaSelector,
  rewriteSchemaDescriptions,
  unionInputSchema,
  valueAtPath,
  type ReadCardSchema,
} from './tool-read-cards.js';
export {
  applyBatchInputs,
  withoutBatchGuidance,
  batchOutcomeFor,
  projectFailedBatch,
  batchDescriptorFor,
  batchItemRequiredFields,
  batchEligibilityFor,
  defaultBatchableTools,
  withBatchInput,
  DEFAULT_MAX_BATCH_ITEMS,
  type BatchableTool,
  type BatchEligibility,
  type BatchOptOut,
  type BatchResult,
  type BatchItemResult,
} from './batch-tool-inputs.js';

export type { MediaProviderCatalogPolicy, MediaProviderOption, ProviderPreset, ProviderPresetKind } from './provider-catalog.js';

export { ToolRegistryToken } from './tool-tokens.js';
export type { CommandHistoryRecorder, CommandHistoryStep } from './contracts/command-history.js';

export { createCommandHistoryRecorder, commandHistorySizeBytes, type CommandHistory, type CommandHistoryLimits, type CommandHistoryPort } from './command-history.js';

export { classifyControlAction } from './control-action.js';
