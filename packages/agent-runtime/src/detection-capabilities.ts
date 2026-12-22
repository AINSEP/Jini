import type { RuntimeAgentDef, RuntimeCapabilityMap } from '@jini-ai/core/contracts/agents';
import { execAgentFile } from './invocation.js';
import { defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';

/** Failed probes disable declared flags, including gates whose unknown value allows native delivery. */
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
  const { stdout } = await execAgentFile({ command: launchPath, args: [...helpArgs] }, { options: { env, timeout: 5000, maxBuffer: 4 * 1024 * 1024 } });
  const caps: RuntimeCapabilityMap = {};
  for (const [flag, key] of Object.entries(capabilityFlags)) {
    caps[key] = listsFlag({ help: String(stdout), flag });
  }
  return caps;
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
 * A no-op when the def declares no probe or the map already has an entry (a `detectAgents` result
 * wins). Probes once per def id + launch path for the life of the process. A failed probe records
 * declared flags as false so the overlay can fall back, and is not retried on every run.
 *
 * @param def - The def about to be spawned.
 * @param launchPath - The resolved executable the run will spawn.
 * @param env - The env the run will spawn with.
 * @complexity O(1) after the first call per def + path; the first call costs one `--help` spawn (5 s cap).
 */
export function ensureAgentCapabilities(
  { def, launchPath, env }: { def: RuntimeAgentDef; launchPath: string; env: NodeJS.ProcessEnv },
  { state = defaultRuntimeState, probe = readCapabilities }: {
    state?: AgentRuntimeState;
    probe?: (required: { helpArgs: readonly string[]; capabilityFlags: Readonly<Record<string, string>>; launchPath: string; env: NodeJS.ProcessEnv }, optional: Record<string, never>) => Promise<RuntimeCapabilityMap>;
  } = {},
): Promise<void> {
  const agentCapabilities = state.capabilities;
  const capabilityProbes = state.capabilityProbes;
  const { helpArgs, capabilityFlags } = def;
  if (!helpArgs || !capabilityFlags || agentCapabilities.has(def.id)) return Promise.resolve();
  const key = `${def.id}\u0000${launchPath}`;
  const existing = capabilityProbes.get(key);
  if (existing) return existing;
  const pending = probe({ helpArgs, capabilityFlags, launchPath, env }, {}).then(
    (caps) => {
      if (!agentCapabilities.has(def.id)) agentCapabilities.set(def.id, caps);
    },
    () => {
      if (!agentCapabilities.has(def.id)) agentCapabilities.set(def.id, deniedCapabilities(capabilityFlags));
    },
  );
  capabilityProbes.set(key, pending);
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
    if (force) state.capabilityProbes.delete(capabilityKey);
  }
  await ensureAgentCapabilities({ def, launchPath, env: probeEnv }, { state });
  return state.capabilities.get(def.id);
}
