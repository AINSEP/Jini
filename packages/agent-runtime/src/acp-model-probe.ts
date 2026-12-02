/**
 * @module acp-model-probe
 * Replaceable live-model probe for ACP-based runtime defs. The default uses the native,
 * prompt-free initialize/session-new handshake; setAcpModelProbe installs a host implementation
 * and null restores native transport. noopAcpModelProbe is an explicit opt-out that returns no
 * live models, allowing detection to fall back to the def's static catalog.
 */
import type { AcpModelProbe, AcpModelProbeRequest, RuntimeModelOption } from '@jini-ai/core/contracts/agents';
import { detectAcpModels as probeNativeModels, detectAcpModelMetadata } from './agent-protocol/acp/models.js';
import { defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';

export const noopAcpModelProbe: AcpModelProbe = {
  async detectModels() {
    return [];
  },
};

/** Native adapter selected once by each host composition; independent of the compatibility setter. */
export const nativeAcpModelProbe: AcpModelProbe = {
  detectModels: (required, optional = {}) => probeNativeModels(required, optional),
  detectMetadata: (required, optional = {}) => detectAcpModelMetadata(required, optional),
};

/** Compatibility setter for unbound definitions. Owned hosts keep their selected transport.
 * Pass `null` to restore the native transport for the legacy wrapper. The installed probe lives on
 * a runtime state (the default one unless given) — compatibility functions use defaultRuntimeState. */
export function setAcpModelProbe({ probe }: { probe: AcpModelProbe | null }, { state = defaultRuntimeState }: { state?: AgentRuntimeState } = {}): void {
  if (probe) state.unboundAcpModelProbe = probe;
  else delete state.unboundAcpModelProbe;
}

/** Delegate to an explicit host probe, or the probe installed on the (default) state's compatibility slot. */
export async function detectAcpModels(requiredArgs: Pick<AcpModelProbeRequest, "bin" | "args">, optionalArgs: Omit<AcpModelProbeRequest, "bin" | "args"> & { probe?: AcpModelProbe; state?: AgentRuntimeState } = {}): Promise<RuntimeModelOption[]> {
  const { state = defaultRuntimeState, probe = state.unboundAcpModelProbe ?? nativeAcpModelProbe, ...request } = optionalArgs;
  return probe.detectModels(requiredArgs, request);
}
