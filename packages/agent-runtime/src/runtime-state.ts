/** Mutable runtime data belongs to one host. Compatibility functions use defaultRuntimeState. */

import type { AcpModelProbe, RuntimeCapabilityMap, RuntimeModelOption, ModelCacheEntry, ModelDiscoveryDeps } from '@jini-ai/core/contracts/agents';
import type { DetectedAgent } from './types.js';
import type { CapabilityProbeFailureReporter, CapabilityProbeRetry } from './capability-probe-failure.js';

export interface AgentRuntimeState {
  /** Keep binary-specific flags from following an agent id to a different executable. */
  readonly cliVersions: Map<string, string>;
  /** One in-flight or settled detection per launch scope; catalog expiry refreshes only models. */
  readonly detections: Map<string, Promise<DetectedAgent>>;
  readonly capabilities: Map<string, RuntimeCapabilityMap>;
  /** One in-flight or settled `--help` probe per def id + launch path, so a run re-spawns it only to retry a failure. */
  readonly capabilityProbes: Map<string, Promise<void>>;
  /** Failed probes awaiting a retry, keyed like `capabilityProbes`. */
  readonly capabilityFailures: Map<string, CapabilityProbeRetry>;
  /** Told once about each failed `--help` probe; the host decides how to log it. */
  onCapabilityProbeFailure?: CapabilityProbeFailureReporter;
  readonly liveModelCache: Map<string, Set<string>>;
  readonly liveModelOrder: Map<string, string[]>;
  readonly claudeModels: Map<string, { expiresAt: number; value: Promise<readonly RuntimeModelOption[] | null> }>;
  /** Host-owned transport. Absent only for legacy definitions using the compatibility wrapper. */
  acpModelProbe?: AcpModelProbe;
  /** Probe installed by the `setAcpModelProbe` compatibility setter for definitions bound to no host.
   * Kept apart from `acpModelProbe` so the setter never changes a host's selected transport. */
  unboundAcpModelProbe?: AcpModelProbe;
  discoveryDeps?: ModelDiscoveryDeps;
  readonly modelCatalog: Map<string, ModelCacheEntry>;
  readonly executable: {
    /** Env var names consulted by detection-home/resource-root resolution. */
    envNames: { agentHomeEnvVar: string; resourceRootEnvVar: string };
    toolchainKey: string | null; toolchainDirs: string[] | null; toolchainDirsAt: number;
  };
  /** Clear settled caches after host operations finish; retain its configured env names. */
  clear(required: Record<string, never>, optional: Record<string, never>): void;
}
/** Independent state, including in-flight probes, for each embedding host.
 * Returns empty owned maps; no I/O. @complexity O(1) initialization; retained data grows with probes. */
export function createAgentRuntimeState(_required: Record<string, never>, _optional: Record<string, never> = {}): AgentRuntimeState {
  const state: AgentRuntimeState = {
    cliVersions: new Map(), detections: new Map(), capabilities: new Map(), capabilityProbes: new Map(), capabilityFailures: new Map(),
    liveModelCache: new Map(), liveModelOrder: new Map(),
    claudeModels: new Map(), modelCatalog: new Map(),
    executable: { envNames: { agentHomeEnvVar: 'AGENT_RUNTIME_HOME', resourceRootEnvVar: 'AGENT_RUNTIME_RESOURCE_ROOT' }, toolchainKey: null, toolchainDirs: null, toolchainDirsAt: 0 },
    clear() {
      policyDetectionStates.delete(state);
      state.cliVersions.clear(); state.detections.clear(); state.capabilities.clear(); state.capabilityProbes.clear(); state.capabilityFailures.clear();
      state.liveModelCache.clear(); state.liveModelOrder.clear();
      state.claudeModels.clear(); state.modelCatalog.clear();
      state.executable.toolchainKey = null; state.executable.toolchainDirs = null; state.executable.toolchainDirsAt = 0;
    },
  };
  return state;
}
/* Separate policy evidence from the mutable evidence used for launches. */
export const policyDetectionStates = new WeakMap<AgentRuntimeState, Map<string, AgentRuntimeState>>();

export const defaultRuntimeState = createAgentRuntimeState({});

/** Compatibility view of the default host capability map. */
export const agentCapabilities = defaultRuntimeState.capabilities;
