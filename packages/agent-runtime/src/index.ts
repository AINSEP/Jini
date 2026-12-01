/**
 * @module @jini-ai/agent-runtime
 * Public runtime catalog, detection, launch and stream parsers plus ACP/pi-rpc transports.
 * Host-specific prompt, sandbox/environment, telemetry, account-failure and profile behavior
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
export * from './capabilities.js';
export * from './invocation.js';
export * from './metadata.js';
export * from './executables.js';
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
export * from './log-file.js';
export * from './amr-model-cache.js';
export * from './model-catalog-cache.js';

// Registry + defs.
export * from './registry.js';
export * from './defs/index.js';
// Stream parsers expose their event unions so consumers cannot guess nonexistent payload fields.
// json-event-stream remains a generic ParserKind-dispatched parser with Record<string, unknown>;
// an accurate union across its many CLI formats requires a separate contract decision.
export { createClaudeStreamHandler, type ClaudeStreamEvent } from './claude-stream.js';
export { createJsonEventStreamHandler } from './json-event-stream.js';
export { createQoderStreamHandler, type QoderEvent } from './qoder-stream.js';

// Host-injected seams; each owner documents its contract.
export * from './amr-profile-resolver.js';
// `probeAcpModels` is the replaceable probe used by defs/shared.ts; the native ACP transport
// keeps `detectAcpModels`. See acp-model-probe.ts for defaults and injection behavior.
export {
  noopAcpModelProbe,
  setAcpModelProbe,
  detectAcpModels as probeAcpModels,
} from './acp-model-probe.js';
export * from './runtime-def-binding.js';
export * from './runtime-port-bindings.js';
export * from './defs/codex/options.js';
export * from './defs/pi/options.js';
export * from './artifact-taxonomy.js';
export * from './telemetry-sink.js';

// LLM-provider integrations (BYOK model catalogs, OAuth+PKCE, gateway helpers).
export * from './providers/index.js';

/** ACP + pi-rpc protocol adapters over the shared JSON-line-stream core. See aliases above. */
export {
  createJsonLineStream,
  type AcpMcpServerInput,
  type AcpPermissionDecision,
  type AcpPermissionHandler,
  type AcpPermissionOption,
  type AcpPermissionRequest,
  type AcpSessionController,
  type ModelOption,
  type AttachAcpSessionOptions,
  type AccountFailure,
  type AccountFailureClassifier,
  buildAcpSessionNewParams,
  normalizeModels,
  detectAcpModels,
  attachAcpSession,
  noopAccountFailureClassifier,
  mapPiRpcEvent,
  attachPiRpcSession,
  type PiRpcSession,
  type PiRpcSessionOptions,
} from './agent-protocol/index.js';

export * from './model-discovery-native.js';
export { getRuntimeModelDiscoveryDeps, defaultModelDiscoveryDeps, parseClaudeInitializeMetadata, parsePiRpcMetadata } from './model-discovery-adapters.js';

export * from './runtime-state.js';

export * from './native-runtime.js';
