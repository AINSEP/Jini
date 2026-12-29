/**
 * @module @jini-ai/agent-runtime
 * Public runtime catalog, detection, launch and stream parsers plus ACP/pi-rpc transports.
 * Host-specific prompt, sandbox/environment, telemetry, account-failure behavior
 * enters through the ports documented at each owner, never through a product dependency.
 * Skills/craft are content, not runtime compilation inputs: skill bundles can contain standalone
 * templates with their own TypeScript dependencies.
 * Alias contracts are documented beside their exports below; internal consumers import their
 * local implementations directly, so barrel aliases do not redirect those calls.
 */

// Core contract and diagnostic types.
export * from './types.js';
export * from './native-tool-policy.js';
export * from './native-permissions.js';
export * from './claude-filesystem-policy.js';

// Generic supporting modules.
export * from './paths.js';
export * from './models.js';
export * from './invocation.js';
export * from './metadata.js';
export {
  agentBinEnvKey,
  agentSearchDirs,
  codexAppBundleCandidates,
  configureExecutableResolutionEnv,
  inspectAgentExecutableResolution,
  resolveAgentExecutable,
  resolveAmrOpenCodeExecutable,
  resolveDetectionHome,
  resolveOnPath,
  userToolchainBinDirs,
  type ExecutableResolutionOptions,
} from './executables.js';
export * from './role-marker-guard.js';
export * from './auth.js';
export * from './env.js';
export * from './launch.js';
export * from './resolution.js';
export * from './terminal-launch.js';
export * from './diagnostics.js';
export * from './detection.js';
export * from './prompt-budget.js';
export * from './prompt-file.js';
export { stageCliImages, type CliImage } from './cli-attachments.js';
export { stageCliAttachments } from './attachment-staging.js';
export * from './log-file.js';
export * from './model-catalog-cache.js';

// Registry + defs.
export { deleteCodexSession } from "./defs/codex/delete-session.js";
export * from './registry.js';
export * from './multiple-agents.js';
// Stream parsers expose their event unions so consumers cannot guess nonexistent payload fields.
// json-event-stream remains a generic ParserKind-dispatched parser with Record<string, unknown>;
// an accurate union across its many CLI formats requires a separate contract decision.
export { createClaudeStreamHandler } from './claude-stream-handler.js';
export type { ClaudeStreamEvent } from './claude-stream.js';
export { createJsonEventStreamHandler } from './json-event-stream.js';
export { createQoderStreamHandler, type QoderEvent } from './qoder-stream.js';

// Host-injected seams; each owner documents its contract.
export * from './runtime-def-binding.js';
export * from './runtime-port-bindings.js';
export * from './defs/codex/options.js';
export * from './defs/pi/options.js';
export * from './telemetry-sink.js';

// LLM-provider integrations (BYOK model catalogs, OAuth+PKCE, gateway helpers).
export * from './providers/index.js';

/** ACP + pi-rpc protocol adapters over the shared JSON-line-stream core. See aliases above. */
export {
  type AcpMcpServerInput,
  type AcpPermissionDecision,
  type AcpPermissionHandler,
  type AcpPermissionOption,
  type AcpPermissionRequest,
  type AcpSessionController,
  type ModelOption,
  type AttachAcpSessionOptions,
  type AccountFailure,
  attachAcpSession,
  attachPiRpcSession,
  type PiRpcSession,
  type PiRpcSessionOptions,
} from './agent-protocol/index.js';

export * from './model-discovery-native.js';
export { getRuntimeModelDiscoveryDeps, defaultModelDiscoveryDeps, parseClaudeInitializeMetadata, parsePiRpcMetadata } from './model-discovery-adapters.js';

export { agentCapabilities, createAgentRuntimeState, defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';
export type { CapabilityProbeFailure, CapabilityProbeFailureReporter, CapabilityProbeRetry } from './capability-probe-failure.js';

export * from './native-runtime.js';
export type { CodexDefOptions, CodexProfileState } from './defs/codex/options.js';

export * from './opencode-log.js';



export * from './amr-model-cache.js';
export * from './amr-profile-resolver.js';
export * from './artifact-taxonomy.js';
export { noopAcpModelProbe, setAcpModelProbe, detectAcpModels as probeAcpModels } from './acp-model-probe.js';
export * from './defs/aider/index.js';
export * from './defs/amp/index.js';
export * from './defs/amr/index.js';
export * from './defs/antigravity/index.js';
export * from './defs/auggie/index.js';
export * from './defs/claude/index.js';
export * from './defs/cline/index.js';
export * from './defs/codebuddy/index.js';
export * from './defs/codex/index.js';
export * from './defs/crush/index.js';
export * from './defs/cursor-agent/index.js';
export * from './defs/droid/index.js';
export * from './defs/deepseek/index.js';
export * from './defs/devin/index.js';
export * from './defs/goose/index.js';
export * from './defs/grok-build/index.js';
export * from './defs/hermes/index.js';
export * from './defs/kilo/index.js';
export * from './defs/kimi/index.js';
export * from './defs/kiro/index.js';
export * from './defs/mimo/index.js';
export * from './defs/opencode-acp/index.js';
export * from './defs/opencode/index.js';
export * from './defs/pi/index.js';
export * from './defs/qoder/index.js';
export * from './defs/qwen/index.js';
export * from './defs/reasonix/index.js';
export * from './defs/trae-cli/index.js';
export * from './defs/vibe/index.js';
export { createJsonLineStream, buildAcpSessionNewParams, normalizeModels, detectAcpModels, noopAccountFailureClassifier, mapPiRpcEvent, parsePiModels as parsePiRpcModels } from './agent-protocol/index.js';
// Capability state is exported by runtime-state; keep one canonical map owner.
export * from './pi-models.js';
export * from './mmd-routes.js';
export * from './mcp.js';
export * from './model-registry.js';
export * from './prompt-augmenter.js';
export { DeleteApprovalError, readDeleteRevision } from './delete-approval.js';
export type { DeleteTargetKind, ResolvedDeleteTarget, DeleteApprovalProposal, DeleteApprovalDecision,
  DeleteContext, DeleteApprovalPort, DeleteScope, DeleteProposalCall } from './delete-approval.js';
export { prepareDeleteMessage, createMcpDeleteHook } from './delete-message.js';
export type { DeleteBinding, DeleteCall, DeleteAction, DeleteExecutor, DeleteOutcome } from './delete-message.js';
export { createNativeDeleteHook } from './native-delete-hook.js';
export { classifyDeleteShell } from './native-delete-policy.js';
export { NativeDeleteTurn } from './native-delete-turn.js';
