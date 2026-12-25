import type { RuntimeAgentDef, RuntimeCapabilityMap } from '@jini-ai/core/contracts/agents';
import {
  capabilityRetryDelayMs,
  describeProbeError,
  isProbeCancelled,
  type CapabilityProbeFailure,
} from './capability-probe-failure.js';
import { inAgentScope } from './agent-turns.js';
import { execAgentFile } from './invocation.js';
import { defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';

/** Failed probes disable declared flags, including gates whose unknown value allows native delivery.
 * A retry that succeeds replaces them. */
function deniedCapabilities(flags: Readonly<Record<string, string>>): RuntimeCapabilityMap {
  return Object.fromEntries(Object.values(flags).map(key => [key, false]));
}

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
  const { stdout, stderr } = await execAgentFile({ command: launchPath, args: [...helpArgs] }, { options: { env, timeout: 5000, maxBuffer: 4 * 1024 * 1024 } });
  // Some CLIs print help to stderr. The streams are not joined: beside real help, a stderr warning can name a flag.
  const help = String(stdout).trim() === '' ? String(stderr) : String(stdout);
  const caps: RuntimeCapabilityMap = {};
  for (const [flag, key] of Object.entries(capabilityFlags)) {
    caps[key] = listsFlag({ help, flag });
  }
  return caps;
}

/** True once a probe (or `detectAgents`) read this def's flags; a failed probe's flags-off map is not that. */
function hasProbedCapabilities({ state, defId }: { state: AgentRuntimeState; defId: string }): boolean {
  const current = state.capabilities.get(defId);
  if (current === undefined) return false;
  return ![...state.capabilityFailures.values()].some(retry => retry.denied === current);
}

/** The shared probe a caller should await, or `undefined` when one has to be started. */
function reusableProbe(
  { state, defId, key }: { state: AgentRuntimeState; defId: string; key: string },
  { now }: { now: () => number },
): Promise<void> | undefined {
  const existing = state.capabilityProbes.get(key);
  const retry = state.capabilityFailures.get(key);
  if (!existing || !retry) return existing;
  if (now() >= retry.retryAt) {
    // Nothing further is due until this retry settles, so concurrent runs share it.
    retry.retryAt = Number.POSITIVE_INFINITY;
    return undefined;
  }
  if (!state.capabilities.has(defId)) state.capabilities.set(defId, retry.denied);
  return existing;
}

function recordProbedCapabilities(
  { state, defId, key }: { state: AgentRuntimeState; defId: string; key: string },
  caps: RuntimeCapabilityMap,
): void {
  // Checked before the record is dropped: a flags-off map is replaced, a `detectAgents` result is kept.
  if (!hasProbedCapabilities({ state, defId })) state.capabilities.set(defId, caps);
  state.capabilityFailures.delete(key);
}

function reportProbeFailure(state: AgentRuntimeState, failure: CapabilityProbeFailure): void {
  try {
    state.onCapabilityProbeFailure?.(failure);
  } catch {
    // A host's reporter must not turn a handled probe failure into a failed launch.
  }
}

/** Leave this run on flags-off and schedule the next probe. A cancelled probe is due again at once. */
function recordFailedProbe(
  { state, defId, key, flags, env, error }: {
    state: AgentRuntimeState; defId: string; key: string; flags: Readonly<Record<string, string>>; env: NodeJS.ProcessEnv; error: unknown;
  },
  { now }: { now: () => number },
): void {
  const retry = state.capabilityFailures.get(key) ?? { failures: 0, retryAt: 0, denied: deniedCapabilities(flags) };
  const cancelled = isProbeCancelled({ error });
  const failures = cancelled ? retry.failures : retry.failures + 1;
  const retryAfterMs = cancelled ? 0 : capabilityRetryDelayMs({ failures });
  state.capabilityFailures.set(key, { failures, retryAt: now() + retryAfterMs, denied: retry.denied });
  if (!state.capabilities.has(defId)) state.capabilities.set(defId, retry.denied);
  if (!cancelled) reportProbeFailure(state, { agentId: defId, ...describeProbeError({ error, env }), retryAfterMs });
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
 * the flags it found missing. A failed probe records declared flags as false so the overlay can fall
 * back; a later run probes again after a delay that doubles from 5 s to 10 minutes, and each failure
 * goes to `state.onCapabilityProbeFailure`. Never rejects.
 *
 * @param def - The def about to be spawned.
 * @param launchPath - The resolved executable the run will spawn.
 * @param env - The env the run will spawn with.
 * @complexity O(failed probes) once probed; a probe costs one `--help` spawn (5 s cap).
 */
export function ensureAgentCapabilities(
  { def, launchPath, env }: { def: RuntimeAgentDef; launchPath: string; env: NodeJS.ProcessEnv },
  { state = defaultRuntimeState, probe = readCapabilities, now = Date.now }: {
    state?: AgentRuntimeState;
    probe?: (required: { helpArgs: readonly string[]; capabilityFlags: Readonly<Record<string, string>>; launchPath: string; env: NodeJS.ProcessEnv }, optional: Record<string, never>) => Promise<RuntimeCapabilityMap>;
    now?: () => number;
  } = {},
): Promise<void> {
  const { helpArgs, capabilityFlags } = def;
  const defId = def.id;
  if (!helpArgs || !capabilityFlags || hasProbedCapabilities({ state, defId })) return Promise.resolve();
  const key = `${defId}\u0000${launchPath}`;
  const existing = reusableProbe({ state, defId, key }, { now });
  if (existing) return existing;
  const pending = inAgentScope({ agentId: defId, work: () => probe({ helpArgs, capabilityFlags, launchPath, env }, {}) }).then(
    (caps) => recordProbedCapabilities({ state, defId, key }, caps),
    (error: unknown) => recordFailedProbe({ state, defId, key, flags: capabilityFlags, env, error }, { now }),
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
  if (force || !state.capabilityProbes.has(capabilityKey)) {
    state.capabilities.delete(def.id);
    if (force) {
      state.capabilityProbes.delete(capabilityKey);
      state.capabilityFailures.delete(capabilityKey);
    }
  }
  await ensureAgentCapabilities({ def, launchPath, env: probeEnv }, { state });
  // A failed probe's flags-off map is not evidence, so the caller never stores it again after a retry.
  return hasProbedCapabilities({ state, defId: def.id }) ? state.capabilities.get(def.id) : undefined;
}
