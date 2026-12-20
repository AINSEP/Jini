/**
 * @file Boot and provider-admission phases of the plugin runtime core (G08 split): first-boot
 * defaults, the boot conflict pass, per-plugin re-attach and bounded provider loading. Every failure
 * here is logged and isolated per plugin; nothing throws out of boot.
 */
import { PluginDiscoveryFault, pluginFailureStep } from "../boot-failure.js";
import { observed } from "@jini-ai/core/errors/idioms";
import { initializeBundledPlugins } from "../bundled-initialization.js";
import type { PluginDiscoveryRecord } from "../discovery-types.js";
import { quarantinePlugin } from "../quarantine.js";
import { describeBootConflictQuarantine, type PluginConflict } from "../plugin-claims.js";
import { assertPluginInstallIdle } from "./install.js";
import { PluginLoadError } from "./loader.js";
import { declaresProviders } from "./runtime-load-target.js";
import { attachPlugin, onPluginDisabled, onPluginEnabled } from "./runtime-activation.js";
import { discoverActivePlugins, discoverPlugins, listPluginConflicts } from "./runtime-conflicts.js";
import { warnPluginRuntimeFailure, type RuntimeState } from "./runtime-state.js";

type RuntimeArgs<E, O> = { state: RuntimeState<E, O> };

/** Boot-time conflict pass (2026-10-04): the newer plugin of every conflicting pair is turned off
 * through the same durable quarantine record hook failures use, with the clash as its reason, so
 * it shows on the admin row and stays off on the next boot instead of racing the older one. */
async function quarantineConflictingAtBoot<E, O>(
  { state, conflicts, enabledIds }: RuntimeArgs<E, O> & { conflicts: ReadonlyMap<string, readonly PluginConflict[]>; enabledIds: ReadonlySet<string> },
  _options = {},
): Promise<ReadonlySet<string>> {
  const quarantined = new Set<string>();
  for (const [pluginId, pluginConflicts] of conflicts) {
    if (!enabledIds.has(pluginId)) continue;
    const reason = describeBootConflictQuarantine({ conflicts: pluginConflicts });
    await quarantinePlugin({ deps: state.quarantineDeps, input: { pluginId, workspaceId: state.required.workspaceId, consecutiveFailures: 0, reason } });
    onPluginDisabled({ state, pluginId });
    state.logger.warn({ message: `'${pluginId}' quarantined at boot: conflicts with another active plugin.` });
    quarantined.add(pluginId);
  }
  return quarantined;
}

type BootDiscoveryReports = { reportedDiscovery: Set<string> };

function warnBootDiscovery<E, O>({ state, reportedDiscovery, error, step, message }: RuntimeArgs<E, O> & BootDiscoveryReports & {
  error: unknown; step: string; message: string;
}): void {
  // The bundled-default and active-conflict scans can both hit the same on-disk fault this boot.
  if (error instanceof PluginDiscoveryFault) {
    const key = pluginFailureStep(error, step);
    if (reportedDiscovery.has(key)) return;
    reportedDiscovery.add(key);
  }
  warnPluginRuntimeFailure({ state, failure: error, step, message });
}

async function initializeBootDefaults<E, O>({ state, reportedDiscovery }: RuntimeArgs<E, O> & BootDiscoveryReports, _options = {}) {
  const { optional, required } = state;
  // Serialize first-boot defaults with boot attachment. Existing disabled/quarantined rows win.
  const initialized = await initializeBundledPlugins({
    deps: { clock: required.clock, repo: required.activationRepo, discovery: optional.bundledEnabledIds?.length ? await discoverPlugins({ state }).catch((error: unknown) => {
      warnBootDiscovery({ state, reportedDiscovery, error, step: "Discover bundled plugins", message: "Could not discover bundled plugins. Chart providers remain unavailable." });
      return [];
    }) : [], onEnabled: (pluginId) => onPluginEnabled({ state, pluginId }) },
    input: { workspaceId: required.workspaceId, pluginIds: optional.bundledEnabledIds ?? [] },
  });
  for (const failure of initialized.failed) {
    warnPluginRuntimeFailure({ state, failure: failure.error, step: "Initialize bundled plugin", message: `Could not initialize bundled plugin '${failure.pluginId}'.` });
  }
  return initialized;
}

/** Discovery + conflict quarantine for the enabled set. Returns null (after turning every enabled plugin
 * off) when the pass could not finish. */
async function runBootConflictPass<E, O>(
  { state, enabledHere, reportedDiscovery }: RuntimeArgs<E, O> & BootDiscoveryReports & { enabledHere: readonly { pluginId: string }[] },
  _options = {},
): Promise<{ discovery: readonly PluginDiscoveryRecord[]; quarantined: ReadonlySet<string> } | null> {
  try {
    const discovery = await discoverActivePlugins({ state });
    const quarantined = await quarantineConflictingAtBoot({
      state,
      conflicts: await listPluginConflicts({ state, discovery }),
      enabledIds: new Set(enabledHere.map((record) => record.pluginId)),
    });
    return { discovery, quarantined };
  } catch (error) {
    // Fail closed: without a finished conflict pass there is no telling which of two clashing
    // plugins should run, so none is attached this boot (each would previously have failed its
    // own discovery read here anyway). Logged, not thrown — same isolation as a per-plugin failure.
    warnBootDiscovery({ state, reportedDiscovery, error, step: "Check plugin boot conflicts", message: "boot conflict check failed, no plugin attached" });
    for (const record of enabledHere) onPluginDisabled({ state, pluginId: record.pluginId });
    return null;
  }
}

export async function attachEnabledPluginsAtBoot<E, O>({ state }: RuntimeArgs<E, O>, _options = {}): Promise<void> {
  await state.snapshots?.ready;
  const reportedDiscovery = new Set<string>();
  const initialized = await initializeBootDefaults({ state, reportedDiscovery }, {});
  const records = await state.required.activationRepo.listAll();
  const enabledHere = records.filter(
    (record) => record.workspaceId === state.required.workspaceId && record.enabled
  );
  if (enabledHere.length === 0) return;
  const pass = await runBootConflictPass({ state, enabledHere, reportedDiscovery });
  if (pass === null) return;
  for (const record of enabledHere) {
    // The initializer already attached it.
    if (pass.quarantined.has(record.pluginId) || initialized.enabled.includes(record.pluginId)) continue;
    await reattachBootPlugin({ state, pluginId: record.pluginId, discovery: pass.discovery });
  }
}

async function reattachBootPlugin<E, O>({ state, pluginId, discovery }: RuntimeArgs<E, O> & { pluginId: string; discovery: readonly PluginDiscoveryRecord[] }, _options = {}): Promise<void> {
  const { installDir } = state;
  try {
    if (installDir !== undefined) await assertPluginInstallIdle({ installDir });
    const discovered = discovery.find((candidate) => candidate.id === pluginId);
    if (!discovered) throw new PluginLoadError(pluginId, "PLUGIN_EXPORT_INVALID");
    // A tier-1 plugin has no code to re-attach; its declared types were stored at enable.
    if (discovered.manifest?.tier === "tier-1") return;
    if (declaresProviders({ manifest: discovered.manifest })) {
      // A host can preload providers before other boot work. Attach the remaining enabled ones here.
      if (state.loadedVersions.get(pluginId) !== discovered.version) {
        await attachProviderWithin({ state, record: discovered, timeoutMs: 10_000 });
      }
      return;
    }
    await attachPlugin({ state, pluginId, record: discovered });
  } catch (error) {
    warnPluginRuntimeFailure({ state, failure: error, step: "Reattach plugin at boot", message: `boot re-attach failed for '${pluginId}'` });
  }
}

/** Import + setup of one selected provider plugin, bounded: boot never waits on a stalled plugin. On the
 *  deadline the caller revokes the selection (`onPluginDisabled`), so a late setup cannot publish. */
async function attachProviderWithin<E, O>({ state, record, timeoutMs }: RuntimeArgs<E, O> & { record: PluginDiscoveryRecord; timeoutMs: number }, _options = {}): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`provider plugin load timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  const attached = attachPlugin({ state, pluginId: record.id, record });
  // Observed even after the deadline wins, so a late failure is never an unhandled rejection.
  observed({ promise: attached });
  try { await Promise.race([attached, deadline]); }
  catch (error) { onPluginDisabled({ state, pluginId: record.id }); throw error; }
  finally { clearTimeout(timer); }
}

/** Ids of the plugins whose activation row is enabled in THIS workspace. */
async function enabledPluginIds<E, O>({ state }: RuntimeArgs<E, O>, _options = {}): Promise<ReadonlySet<string>> {
  return new Set((await state.required.activationRepo.listAll())
    .filter((row) => row.workspaceId === state.required.workspaceId && row.enabled).map((row) => row.pluginId));
}

export async function listProviderPlugins<E, O>({ state }: RuntimeArgs<E, O>, _options = {}) {
  const enabled = await enabledPluginIds({ state });
  return (await discoverActivePlugins({ state }))
    .filter((record) => enabled.has(record.id) && declaresProviders({ manifest: record.manifest }))
    .map((record) => ({ pluginId: record.id, providers: record.manifest!.contributes!.providers! }));
}

export async function loadProviderPlugins<E, O>({ state, pluginIds }: RuntimeArgs<E, O> & { pluginIds: readonly string[] }, options: { timeoutMs?: number } = {}): Promise<readonly string[]> {
  const wanted = new Set(pluginIds);
  if (wanted.size === 0) return [];
  const enabled = await enabledPluginIds({ state });
  const loaded: string[] = [];
  for (const record of await discoverActivePlugins({ state })) {
    if (!wanted.has(record.id) || !enabled.has(record.id) || !declaresProviders({ manifest: record.manifest })) continue;
    // Register each provider generation only once if the host requests it after normal boot.
    if (state.loadedVersions.get(record.id) === record.version) { loaded.push(record.id); continue; }
    try {
      await attachProviderWithin({ state, record, timeoutMs: options.timeoutMs ?? 10_000 });
      loaded.push(record.id);
    } catch (error) {
      warnPluginRuntimeFailure({ state, failure: error, step: "Load provider plugin", message: `provider plugin '${record.id}' failed to load. Its provider remains unavailable.` });
    }
  }
  return loaded;
}
