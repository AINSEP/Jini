/** Extracted from the host plugin lifecycle. Effects are supplied per host context. */
import { createPersistentStateModule } from './persistent-state.js';
import { AGENT_PLUGIN_CONTRACT_VERSION, checkAgentPluginCompatibility, describeAgentPluginCompatibility, agentPluginDependentWarnings } from './compatibility.js';
import { AgentPluginHostIncompatibleError } from '../core/host-incompatible-error.js';
import { createActivationModule, type AgentPluginActivationVerdict } from "./activation.js";
import { createResolveAgentPluginRefsModule } from "./resolve-agent-plugin-refs.js";
import { createAgentPluginUpdateStore, settleAgentPluginUpdateJournal } from "./update-store.js";
import type { AgentPluginLifecyclePorts } from "./ports.js";
import type { InstalledAgentPlugin } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";
import type { SetAgentPluginEnabledInput, SetAgentPluginEnabledResult } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

/**
 * The id named is not installed in this workspace. A distinct class rather than a bare `Error` so
 * each caller can map it to its own boundary's vocabulary — 404 `AGENT_PLUGIN_NOT_FOUND` at the
 * admin route, `ToolInputError` at the tool — without either one string-matching a message.
 */
export class AgentPluginNotInstalledError extends Error {
  constructor({ pluginId }: { readonly pluginId: string }) {
    super(`agent plugin '${pluginId}' is not installed in this workspace`);
    this.name = "AgentPluginNotInstalledError";
  }
}

function notifyActivationChange({ ports, input, previous, enabled }: {
  ports: Pick<AgentPluginLifecyclePorts, "onActivationChanged">;
  input: SetAgentPluginEnabledInput;
  previous: AgentPluginActivationVerdict;
  enabled: boolean;
}): void {
  if ((previous.verdict === "active") !== enabled) {
    try { ports.onActivationChanged?.({ pluginId: input.pluginId, workspaceId: input.workspaceId, enabled, actor: input.actor }, {}); }
    catch { /* An optional observer cannot undo the committed activation. */ }
  }
}

export interface SetAgentPluginsEnabledInput {
  readonly workspaceId: string;
  /** Recorded on every record written, as in the single call. */
  readonly actor: string;
  readonly decisions: readonly { readonly pluginId: string; readonly enabled: boolean }[];
}

/** One decision's result, or what the single call would have thrown for it. */
export type SetAgentPluginsEnabledOutcome = SetAgentPluginEnabledResult | { readonly pluginId: string; readonly error: unknown };

/** Each target revision may declare a different host range. */
function isAgentPluginHostCompatible(plugin: InstalledAgentPlugin): boolean {
  return checkAgentPluginCompatibility({ manifest: plugin, hostVersion: AGENT_PLUGIN_CONTRACT_VERSION, activeProvides: [] }).hostOk;
}

function pickInstalled(installed: readonly InstalledAgentPlugin[], pluginId: string) {
  const plugin = installed.find(candidate => candidate.pluginId === pluginId);
  if (!plugin) throw new AgentPluginNotInstalledError({ pluginId });
  return { installed, plugin };
}

/** The whole listing (compatibility warnings need every plugin's requires/provides) with the named
 *  plugin re-read: from a batch's one snapshot when it holds one. */
async function withOtherPlugins({ workspaceRoot, pluginId, target, listInstalledPlugins }: {
  readonly workspaceRoot: string; readonly pluginId: string; readonly target: ReturnType<typeof pickInstalled>;
  readonly listInstalledPlugins: ReturnType<typeof createResolveAgentPluginRefsModule>['listInstalledPlugins'];
}, { snapshot }: { readonly snapshot?: readonly InstalledAgentPlugin[] | undefined } = {}) {
  const isOther = (id: string) => id !== pluginId;
  const others = snapshot
    ? snapshot.filter(candidate => isOther(candidate.pluginId))
    : await listInstalledPlugins(workspaceRoot, { include: isOther });
  return { installed: [...others, ...target.installed], plugin: target.plugin };
}

/** The toggle's answer; enabling a plugin that replaced another publisher's says so. */
function activationResult({ pluginId, enabled, warnings, installed }: {
  readonly pluginId: string; readonly enabled: boolean; readonly warnings: readonly string[]; readonly installed: readonly InstalledAgentPlugin[];
}): SetAgentPluginEnabledResult {
  const publisherChange = enabled ? installed.find(revision => revision.pluginId === pluginId && revision.publisherChange)?.publisherChange : undefined;
  return { pluginId, enabled, ...(warnings.length ? { warnings } : {}), ...(publisherChange ? { publisherChange } : {}) };
}

function buildModule(ports: AgentPluginLifecyclePorts) {
  const { setAgentPluginActivation, readAgentPluginActivations, resolveAgentPluginActivation, enableBundledAgentPluginUnlessOperatorDisabled, isAgentPluginDisabledByOperator } = createActivationModule(ports);
  const { listInstalledPlugins } = createResolveAgentPluginRefsModule(ports);
  const persistentState = createPersistentStateModule(ports);

  async function findInstalled({ workspaceRoot, pluginId }: { readonly workspaceRoot: string; readonly pluginId: string }, listing: { readonly pluginId?: string } = {}) {
    return pickInstalled(await listInstalledPlugins(workspaceRoot, listing), pluginId);
  }

  /** Refuses a host-incompatible enable; otherwise returns advisory warnings, never blocking. */
  async function enablementWarnings({ input, workspaceRoot, installed, plugin }: {
    readonly input: SetAgentPluginEnabledInput; readonly workspaceRoot: string;
    readonly installed: readonly InstalledAgentPlugin[]; readonly plugin: InstalledAgentPlugin;
  }, { includeDependencyWarnings = true }: { includeDependencyWarnings?: boolean } = {}): Promise<readonly string[]> {
    // Several digests of one id can be installed (a bundled upgrade lands beside the old one), and
    // the listing order is arbitrary, so every installed revision must be host-compatible.
    if (input.enabled && installed.some(revision => revision.pluginId === plugin.pluginId && !isAgentPluginHostCompatible(revision))) {
      throw new AgentPluginHostIncompatibleError({ pluginId: input.pluginId });
    }
    if (!includeDependencyWarnings) return [];
    const activations = await readAgentPluginActivations(workspaceRoot);
    if (!input.enabled) return agentPluginDependentWarnings({ plugin, installed, activations, nextProvides: [] });
    const compatibility = describeAgentPluginCompatibility({ plugin, installed, activations });
    return compatibility.missingRequires.map(id => `Needs ${id}`);
  }

  /** The activation write: unconditional, or (`unlessOperatorDisabled`) the locked conditional enable that
   *  leaves an operator's own "off" as it is. A plugin already active (no record reads as on) needs no
   *  write there: the conditional enable would record it as bundled, and uninstall refuses bundled
   *  plugins. Nor does an operator's "off": it stays without the activations write lock (a read-only
   *  activations file still answers). Runs under the plugin lock every switch takes, so no operator
   *  toggle lands in between.
   *  @returns Whether the plugin is enabled as written. */
  async function writeDecision({ input, workspaceRoot, unlessOperatorDisabled, previous }: {
    readonly input: SetAgentPluginEnabledInput; readonly workspaceRoot: string; readonly unlessOperatorDisabled: boolean; readonly previous: AgentPluginActivationVerdict;
  }): Promise<boolean> {
    if (!unlessOperatorDisabled || !input.enabled) return (await setAgentPluginActivation({ workspaceRoot, pluginId: input.pluginId, enabled: input.enabled, actor: input.actor })).plugins[input.pluginId]!.enabled;
    if (previous.verdict === "active") return true;
    if (await isAgentPluginDisabledByOperator(workspaceRoot, input.pluginId)) return false;
    return await enableBundledAgentPluginUnlessOperatorDisabled({ workspaceRoot, pluginId: input.pluginId, actor: input.actor }) !== "left-disabled-by-operator";
  }

  /** Re-read the target under its lock, even when the batch already has a workspace snapshot.
   * Compatibility warnings need other plugins' requires/provides only if the target can trigger one. */
  async function lockedView({ workspaceRoot, input }: { readonly workspaceRoot: string; readonly input: SetAgentPluginEnabledInput }, { snapshot, includeDependencyWarnings = true }: {
    snapshot?: readonly InstalledAgentPlugin[];
    includeDependencyWarnings?: boolean;
  }) {
    const { pluginId } = input;
    const target = await findInstalled({ workspaceRoot, pluginId }, { pluginId });
    const relevant = input.enabled ? target.plugin.requires : target.plugin.provides;
    if (!includeDependencyWarnings || !relevant?.length) return target;
    return withOtherPlugins({ workspaceRoot, pluginId, target, listInstalledPlugins }, { snapshot });
  }

  /** Whether the record already says what a batch asks. An "off" only the seeder wrote does not: the
   *  operator's own "off" still has to be recorded. */
  async function isRecorded({ input, workspaceRoot, previous }: {
    readonly input: SetAgentPluginEnabledInput; readonly workspaceRoot: string; readonly previous: AgentPluginActivationVerdict;
  }): Promise<boolean> {
    return input.enabled ? previous.verdict === "active" : isAgentPluginDisabledByOperator(workspaceRoot, input.pluginId);
  }

  async function setEnabledLocked({ input, workspaceRoot, unlessOperatorDisabled }: { readonly input: SetAgentPluginEnabledInput; readonly workspaceRoot: string; readonly unlessOperatorDisabled: boolean }, options: { readonly snapshot?: readonly InstalledAgentPlugin[]; readonly includeDependencyWarnings?: boolean } = {}): Promise<SetAgentPluginEnabledResult> {
    // Re-read under the lock: an uninstall or update may have finished while this call waited.
    const { installed, plugin } = await lockedView({ workspaceRoot, input }, options);
    // Boot recovery of an unfinished update would overwrite this decision, so it refuses
    // (PLUGIN_UPDATE_PENDING) until a boot recovers it.
    await settleAgentPluginUpdateJournal({ store: createAgentPluginUpdateStore({ ports, workspaceId: input.workspaceId, pluginId: input.pluginId }) });
    const warnings = await enablementWarnings({ input, workspaceRoot, installed, plugin }, options);
    const previous = await resolveAgentPluginActivation(workspaceRoot, input.pluginId);
    // Always a boolean: setAgentPluginActivation asserts the same id grammar its normalizer keeps and
    // writes a boolean `enabled`, so the record it returns holds this entry (the former
    // `?? input.enabled` fallback was unreachable).
    const enabled = options.snapshot && await isRecorded({ input, workspaceRoot, previous })
      ? input.enabled
      : await writeDecision({ input, workspaceRoot, unlessOperatorDisabled, previous });

    notifyActivationChange({ ports, input, previous, enabled });

    return activationResult({ pluginId: input.pluginId, enabled, warnings, installed });
  }

  /**
   * Serialized with install/update/uninstall of the same plugin by the per-plugin state lock, so a
   * toggle never judges compatibility against a package that is mid-swap. The lock is a
   * non-reentrant file lock: no caller holds it around this function (checked 2026-10-21 in this
   * package and in the host admin route / `plugins_set_enabled` tool).
   * @param optional.unlessOperatorDisabled - An enable a system actor makes on a bundled plugin (a sign-in's
   *   connect defaults): every check above still runs, but the write is the activations-locked conditional
   *   enable, so an operator's own "off" (any disabled record but the seeder's) stays; the result reads false.
   */
  async function setAgentPluginEnabled(input: SetAgentPluginEnabledInput, optional: {
    readonly unlessOperatorDisabled?: boolean;
    /** Opt out when the caller does not show advisory dependency warnings. Every target revision still gets checked. */
    readonly includeDependencyWarnings?: boolean;
  } = {}): Promise<SetAgentPluginEnabledResult> {
    const workspaceRoot = ports.layout.forWorkspace({ workspaceId: input.workspaceId }).root;
    // Checked once before locking so an unknown or ungrammatical id stays a not-installed refusal
    // and never creates workspace or lock directories (the lock path re-asserts the id grammar).
    await findInstalled({ workspaceRoot, pluginId: input.pluginId }, { pluginId: input.pluginId });
    return persistentState.withPluginLock({ workspaceRoot, pluginId: input.pluginId,
      run: () => setEnabledLocked({ input, workspaceRoot, unlessOperatorDisabled: optional.unlessOperatorDisabled === true }, optional) });
  }

  /**
   * {@link setAgentPluginEnabled} for many plugins from one listing, e.g. a host restoring its
   * switches at start. Decisions run in order, each under its own plugin lock with the same result,
   * warnings and errors as the single call; a refused one is reported in place and the rest still
   * run. A plugin whose record already matches is not written again.
   */
  async function setAgentPluginsEnabled({ workspaceId, actor, decisions }: SetAgentPluginsEnabledInput, optional: { readonly unlessOperatorDisabled?: boolean } = {}): Promise<readonly SetAgentPluginsEnabledOutcome[]> {
    const workspaceRoot = ports.layout.forWorkspace({ workspaceId }).root;
    const snapshot = await listInstalledPlugins(workspaceRoot);
    const outcomes: SetAgentPluginsEnabledOutcome[] = [];
    for (const { pluginId, enabled } of decisions) {
      try {
        if (!snapshot.some(plugin => plugin.pluginId === pluginId)) throw new AgentPluginNotInstalledError({ pluginId });
        outcomes.push(await persistentState.withPluginLock({ workspaceRoot, pluginId,
          run: () => setEnabledLocked({ input: { workspaceId, pluginId, enabled, actor }, workspaceRoot, unlessOperatorDisabled: optional.unlessOperatorDisabled === true }, { snapshot }) }));
      } catch (error) {
        outcomes.push({ pluginId, error });
      }
    }
    return outcomes;
  }

  return { setAgentPluginEnabled, setAgentPluginsEnabled };
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one state/queue instance per injected host context. */
export function createSetEnabledModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}
