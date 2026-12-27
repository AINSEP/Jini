import type { RuntimeAgentDef, RuntimeCapabilityMap } from '@jini-ai/core/contracts/agents';
import {
  CAPABILITY_PROBE_TIMEOUT_MS,
  describeProbeError,
  isProbeCancelled,
  type CapabilityProbeFailure,
  type CapabilityProbeRetry,
} from './capability-probe-failure.js';
import { inAgentScope } from './agent-turns.js';
import { execAgentFile } from './invocation.js';
import { defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';

/** Whether the help text lists this exact flag: `--auto` must not match `--auto-something`. O(n). */
function listsFlag({ help, flag }: { help: string; flag: string }): boolean {
  const literal = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w-])${literal}(?![\\w-])`).test(help);
}

/** Runs the def's `--help` probe and maps each advertised flag to its capability key; throws on a failed probe. */
async function readCapabilities(
  { helpArgs, capabilityFlags, launchPath, env }: { helpArgs: readonly string[]; capabilityFlags: Readonly<Record<string, string>>; launchPath: string; env: NodeJS.ProcessEnv },
  _optional: Record<string, never> = {},
): Promise<RuntimeCapabilityMap> {
  const { stdout, stderr } = await execAgentFile({ command: launchPath, args: [...helpArgs] }, { options: { env, timeout: CAPABILITY_PROBE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 } });
  // Some CLIs print help to stderr. The streams are not joined: beside real help, a stderr warning can name a flag.
  const help = String(stdout).trim() === '' ? String(stderr) : String(stdout);
  const caps: RuntimeCapabilityMap = {};
  for (const [flag, key] of Object.entries(capabilityFlags)) {
    caps[key] = listsFlag({ help, flag });
  }
  return caps;
}

/** Why this def's flags are still unknown, when its last probe failed. O(failed probes). */
export function capabilityProbeFailureFor({ state, defId }: { state: AgentRuntimeState; defId: string }): CapabilityProbeRetry | undefined {
  if (state.capabilities.has(defId)) return undefined;
  for (const [key, failure] of state.capabilityFailures) if (key.startsWith(`${defId}\u0000`)) return failure;
  return undefined;
}

function recordProbedCapabilities(
  { state, defId, key }: { state: AgentRuntimeState; defId: string; key: string },
  caps: RuntimeCapabilityMap,
): void {
  // A `detectAgents` result that arrived in the meantime is kept.
  if (!state.capabilities.has(defId)) state.capabilities.set(defId, caps);
  state.capabilityFailures.delete(key);
}

function reportProbeFailure(state: AgentRuntimeState, failure: CapabilityProbeFailure): void {
  try {
    state.onCapabilityProbeFailure?.(failure);
  } catch {
    // A host's reporter must not turn a handled probe failure into a failed launch.
  }
}

/** Keep the flags unknown and the cause readable. Nothing is cached, so the next run probes again. */
function recordFailedProbe(
  { state, defId, key, env, error }: { state: AgentRuntimeState; defId: string; key: string; env: NodeJS.ProcessEnv; error: unknown },
): void {
  state.capabilityProbes.delete(key);
  // A caller that aborted the probe learned nothing about the CLI.
  if (isProbeCancelled({ error })) return;
  const failure = describeProbeError({ error, env });
  state.capabilityFailures.set(key, failure);
  reportProbeFailure(state, { agentId: defId, ...failure, retryAfterMs: 0 });
}

/**
 * Makes sure `agentCapabilities` holds this def's `--help`-probed flags before its `buildArgs` runs.
 *
 * Why this exists: `agentCapabilities` used to be filled ONLY by {@link detectAgents}. A host whose
 * run process never calls `detectAgents` (it lists agents with its own lighter probe, or not at
 * all) left the map empty for every run, so every probe-gated flag stayed off for good — for
 * `claude` that meant no `--include-partial-messages` (no streamed text) and no `--effort`, even on
 * a CLI that supports both. The run path calls this with the exact launch path and env it is about
 * to spawn, so the gate reflects the binary that actually runs.
 *
 * A no-op when the def declares no probe or its flags were already read (a `detectAgents` result
 * wins). A successful probe is kept per def id + launch path for the life of the process, including
 * the flags it found missing. A failed or timed-out probe records nothing: the flags are unknown, not
 * missing, so the next run probes again. Each failure goes to `state.onCapabilityProbeFailure`.
 * Never rejects.
 *
 * @param def - The def about to be spawned.
 * @param launchPath - The resolved executable the run will spawn.
 * @param env - The env the run will spawn with.
 * @complexity O(1) once probed; a probe costs one `--help` spawn (15 s cap).
 */
export function ensureAgentCapabilities(
  { def, launchPath, env }: { def: RuntimeAgentDef; launchPath: string; env: NodeJS.ProcessEnv },
  { state = defaultRuntimeState, probe = readCapabilities }: {
    state?: AgentRuntimeState;
    probe?: (required: { helpArgs: readonly string[]; capabilityFlags: Readonly<Record<string, string>>; launchPath: string; env: NodeJS.ProcessEnv }, optional: Record<string, never>) => Promise<RuntimeCapabilityMap>;
  } = {},
): Promise<void> {
  const { helpArgs, capabilityFlags } = def;
  const defId = def.id;
  if (!helpArgs || !capabilityFlags || state.capabilities.has(defId)) return Promise.resolve();
  const key = `${defId}\u0000${launchPath}`;
  // The shared probe a caller should await, or `undefined` when one has to be started.
  const existing = state.capabilityProbes.get(key);
  if (existing) return existing;
  // Registered before the probe can settle, so a failure always removes its own entry.
  const pending: Promise<void> = inAgentScope({ agentId: defId, work: () => probe({ helpArgs, capabilityFlags, launchPath, env }, {}) }).then(
    (caps) => recordProbedCapabilities({ state, defId, key }, caps),
    (error: unknown) => recordFailedProbe({ state, defId, key, env, error }),
  );
  state.capabilityProbes.set(key, pending);
  return pending;
}

/** Drop stale capability evidence (always on force) and re-probe through the shared cache. */
export async function refreshCapabilities(
  { def, launchPath, probeEnv, state }: { def: RuntimeAgentDef; launchPath: string; probeEnv: NodeJS.ProcessEnv; state: AgentRuntimeState },
  { force }: { force: boolean },
): Promise<RuntimeCapabilityMap | undefined> {
  const capabilityKey = `${def.id}\u0000${launchPath}`;
  if (force || !(state.capabilityProbes.has(capabilityKey) || state.capabilityFailures.has(capabilityKey))) {
    state.capabilities.delete(def.id);
    if (force) {
      state.capabilityProbes.delete(capabilityKey);
      state.capabilityFailures.delete(capabilityKey);
    }
  }
  await ensureAgentCapabilities({ def, launchPath, env: probeEnv }, { state });
  return state.capabilities.get(def.id);
}
