/**
 * @file The shared registry-facing view of a probed coding-agent CLI.
 * Detection and function stripping stay in Agent Runtime. Diagnostic vocabulary comes from the
 * Core execution contract; this registry view deliberately keeps its mutable diagnostic arrays.
 */
import type { DefaultModelResolution, ModelCatalogSnapshot, RuntimeAgentDef, RuntimeModelOption, RuntimeModelSource } from "../agents/index.js";

export type AgentFixIntent = import("../execution.js").AgentFixIntent;

export type AgentDiagnosticReason = import("../execution.js").AgentDiagnosticReason;

export type AgentDiagnosticSeverity = import("../execution.js").AgentDiagnosticSeverity;

/**
 * Why a CLI agent is unavailable or only partially usable, in a shape a UI
 * can render as "one-line reason + fix button(s)" instead of a silent grey
 * card. Vendored from OD's contracts workspace package — see
 * `AgentFixIntent`'s doc comment.
 */
export interface AgentDiagnostic {
  reason: AgentDiagnosticReason;
  severity: AgentDiagnosticSeverity;
  /** Short, human-readable, single-sentence explanation. */
  message: string;
  /** Optional longer context (e.g. the probe's stderr tail). */
  detail?: string;
  /**
   * Directories PATH detection searched, surfaced verbatim for the
   * `not-on-path` case so the user can see where detection looked before
   * being asked to set an explicit binary path.
   */
  searchedDirs?: string[];
  /** Ordered fix affordances the UI should offer for this diagnostic. */
  fixActions?: AgentFixIntent[];
}

export type DetectedAgent = Omit<
  RuntimeAgentDef,
  | 'discoverModels'
  | 'resolveDefaultModel'
  | 'buildArgs'
  | 'listModels'
  | 'fetchModels'
  // A closure like `buildArgs`: `JSON.stringify` would drop the function and leave nothing behind,
  // and a registry consumer has no models list of its own to feed it. Its RESULT is what ships, in
  // the `reasoningOptions` field this same type already carries.
  | 'deriveReasoningOptions'
  | 'fallbackModels'
  // Build-time provenance about the fallback list, for the freshness guard. The fallback list
  // itself is stripped one line above, so a registry consumer has nothing to interpret it
  // against.
  | 'fallbackModelsAssertedAt'
  | 'helpArgs'
  | 'capabilityFlags'
  | 'fallbackBins'
  | 'versionProbeTimeoutMs'
  | 'maxPromptArgBytes'
  | 'env'
  // `inactivityTimeoutMs` is a spawn-time-only hint consumed by a chat-run
  // watchdog. It is not part of a public agent-registry API contract, so
  // omitting it here keeps that response aligned with such a shared
  // web/CLI shape — agents pick it up by reading the runtime def directly,
  // the registry payload stays unchanged.
  | 'inactivityTimeoutMs'
  | 'authProbe'
  // All three of the spawn-orchestration fields are stripped for the same
  // reason `inactivityTimeoutMs` is: they instruct whoever *spawns* the CLI
  // and mean nothing to a registry consumer picking an agent from a list.
  // `stdoutPolicy` and `runtimeLock` additionally carry closures, which a
  // JSON response would silently flatten into a misleading half-object
  // (`{"buffering":"until-close"}` with the sanitizer gone, `{}` for the
  // lock) rather than omit — see `detection.ts#stripFns`.
  | 'needsAgentLogFile'
  | 'stdoutPolicy'
  | 'runtimeLock'
> & {
  models: RuntimeModelOption[];
  modelsSource: RuntimeModelSource;
  modelCatalog?: ModelCatalogSnapshot;
  defaultModelResolution?: DefaultModelResolution;
  available: boolean;
  authStatus?: 'ok' | 'missing' | 'unknown';
  authMessage?: string;
  path?: string;
  version?: string | null;
  diagnostics?: AgentDiagnostic[];
};
