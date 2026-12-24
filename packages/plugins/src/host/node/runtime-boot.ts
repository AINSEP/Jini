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
import { assertPluginInstallIdle, sweepBundledSitePluginLoads, syncBundledSitePlugin } from "./install.js";
import { PluginLoadError } from "./loader.js";
import { declaresProviders } from "./runtime-load-target.js";
import { attachPlugin, detachPlugin, onPluginDisabled, onPluginEnabled } from "./runtime-activation.js";
import { discoverActivePlugins, discoverPlugins, listPluginConflicts } from "./runtime-conflicts.js";
import { ProviderLoadTimeout, recordPluginStartFailure, trackPluginStart, warnPluginRuntimeFailure, type RuntimeState } from "./runtime-state.js";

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
    await detachAfterFailedBootCheck({ state, enabledHere, error });
    return null;
  }
}

async function detachAfterFailedBootCheck<E, O>({ state, enabledHere, error }: RuntimeArgs<E, O> & {
  enabledHere: readonly { pluginId: string }[]; error: unknown;
}): Promise<void> {
  const { activationRepo, workspaceId } = state.required;
  for (const { pluginId } of enabledHere) {
    // A conflict pass may already have quarantined a plugin before it failed.
    const stillEnabled = await activationRepo.getActivation({ pluginId, workspaceId }).then(row => row?.enabled === true, () => true);
    if (!stillEnabled) continue;
    state.startAttempts.delete(pluginId);
    detachPlugin({ state, pluginId });
    recordPluginStartFailure({ state, pluginId, error, fallback: {
      reason: "The plugin could not start because the boot conflict check failed.",
      code: "PLUGIN_BOOT_CHECK_FAILED",
    } });
  }
}

export async function attachEnabledPluginsAtBoot<E, O>({ state }: RuntimeArgs<E, O>, _options = {}): Promise<void> {
  await state.snapshots?.ready;
  await prepareBootBundles({ state });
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

function prepareBootBundles<E, O>({ state }: RuntimeArgs<E, O>): Promise<void> {
  // Provider preloading and normal startup can run together. Share one refresh for both.
  return state.bundledSync ??= syncBootBundles({ state });
}

/** Sync host-owned packages before activation reads any installed version. */
async function syncBootBundles<E, O>({ state }: RuntimeArgs<E, O>): Promise<void> {
  const { installDir } = state;
  if (installDir === undefined) return;
  await sweepBundledSitePluginLoads({ installDir }).catch((failure: unknown) => {
    warnPluginRuntimeFailure({ state, failure, step: "Clean bundled plugin staging", message: "PLUGIN_BUNDLED_CLEANUP_FAILED: Could not clean bundled plugin staging." });
  });
  for (const source of state.optional.bundledSitePlugins ?? []) {
    try {
      const replaced = await syncBundledSitePlugin({ ...source, installDir });
      // First installation and an unchanged digest are not resync events.
      if (replaced) state.logger.warn({ message: `PLUGIN_RESYNCED:${source.id}@${source.version}` });
    } catch (failure) {
      warnPluginRuntimeFailure({ state, failure, step: "Sync bundled plugin", message: `PLUGIN_BUNDLED_SYNC_FAILED: Could not sync '${source.id}@${source.version}'.` });
    }
  }
}

async function reattachBootPlugin<E, O>({ state, pluginId, discovery }: RuntimeArgs<E, O> & { pluginId: string; discovery: readonly PluginDiscoveryRecord[] }, _options = {}): Promise<void> {
  try {
    await attachBootPlugin({ state, pluginId, discovery });
  } catch (error) {
    warnPluginRuntimeFailure({ state, failure: error, step: "Reattach plugin at boot", message: `boot re-attach failed for '${pluginId}'` });
  }
}

async function attachBootPlugin<E, O>({ state, pluginId, discovery }: RuntimeArgs<E, O> & { pluginId: string; discovery: readonly PluginDiscoveryRecord[] }): Promise<void> {
  const discovered = discovery.find((candidate) => candidate.id === pluginId);
  if (discovered && declaresProviders({ manifest: discovered.manifest })) {
    await prepareProviderBoot({ state, pluginId });
    // A host can preload providers before other boot work. Attach the remaining enabled ones here.
    if (state.loadedVersions.get(pluginId) !== discovered.version) {
      await attachProviderWithin({ state, record: discovered, timeoutMs: 10_000 });
    }
    return;
  }
  await trackPluginStart({ state, pluginId, start: async () => {
    if (state.installDir !== undefined) await assertPluginInstallIdle({ installDir: state.installDir });
    if (!discovered) throw new PluginLoadError(pluginId, "PLUGIN_EXPORT_INVALID");
    // A tier-1 plugin has no code to re-attach; its declared types were stored at enable.
    if (discovered.manifest?.tier !== "tier-1") await attachPlugin({ state, pluginId, record: discovered });
  } });
}

async function prepareProviderBoot<E, O>({ state, pluginId }: RuntimeArgs<E, O> & { pluginId: string }): Promise<void> {
  if (state.installDir === undefined) return;
  try {
    await assertPluginInstallIdle({ installDir: state.installDir });
  } catch (error) {
    if (!state.startAttempts.has(pluginId)) recordPluginStartFailure({ state, pluginId, error });
    throw error;
  }
}

/** Import + setup of one selected provider plugin, bounded: boot never waits on a stalled plugin. On the
 *  deadline the caller detaches the selected generation, so a late setup cannot publish. That
 *  caller is the one that started the load, and it revokes on any failure unless a newer load, enable or
 *  disable has already retired it. A caller that overlaps a still-current load of the same version joins
 *  it, waits no longer than its own deadline and revokes nothing. */
async function attachProviderWithin<E, O>({ state, record, timeoutMs }: RuntimeArgs<E, O> & { record: PluginDiscoveryRecord; timeoutMs: number }, _options = {}): Promise<void> {
  const running = state.providerAttachments.get(record.id);
  if (running && running.version === record.version && running.epoch === state.loadEpochs.get(record.id)) {
    try {
      return await withinDeadline({ promise: running.attached, timeoutMs });
    } catch (error) {
      // A waiter's deadline can be shown while the same generation is still running.
      // It does not replace the owner's attempt token or revoke the attachment.
      if (error instanceof ProviderLoadTimeout && state.loadEpochs.get(record.id) === running.epoch) {
        recordPluginStartFailure({ state, pluginId: record.id, error });
      }
      throw error;
    }
  }
  return trackPluginStart({ state, pluginId: record.id, start: () => startProviderAttachment({ state, record, timeoutMs }) });
}

async function startProviderAttachment<E, O>({ state, record, timeoutMs }: RuntimeArgs<E, O> & {
  record: PluginDiscoveryRecord; timeoutMs: number;
}): Promise<void> {
  const attaching = attachPlugin({ state, pluginId: record.id, record });
  // Read before any await: `attachPlugin` has bumped the epoch synchronously.
  const epoch = state.loadEpochs.get(record.id);
  const attachment = { version: record.version, epoch, attached: withinDeadline({ promise: attaching, timeoutMs }) };
  state.providerAttachments.set(record.id, attachment);
  try { await attachment.attached; }
  catch (error) {
    if (state.loadEpochs.get(record.id) === epoch) detachPlugin({ state, pluginId: record.id });
    throw error;
  } finally {
    if (state.providerAttachments.get(record.id) === attachment) state.providerAttachments.delete(record.id);
  }
}

/** `promise`, rejected after `timeoutMs`. */
async function withinDeadline({ promise, timeoutMs }: { promise: Promise<void>; timeoutMs: number }, _options = {}): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderLoadTimeout(`The provider plugin did not start within ${timeoutMs} ms.`)), timeoutMs);
  });
  // Observed even after the deadline wins, so a late failure is never an unhandled rejection.
  observed({ promise });
  try { await Promise.race([promise, deadline]); }
  finally { clearTimeout(timer); }
}

/** Ids of the plugins whose activation row is enabled in THIS workspace. */
async function enabledPluginIds<E, O>({ state }: RuntimeArgs<E, O>, _options = {}): Promise<ReadonlySet<string>> {
  return new Set((await state.required.activationRepo.listAll())
    .filter((row) => row.workspaceId === state.required.workspaceId && row.enabled).map((row) => row.pluginId));
}

export async function listProviderPlugins<E, O>({ state }: RuntimeArgs<E, O>, _options = {}) {
  await prepareBootBundles({ state });
  const enabled = await enabledPluginIds({ state });
  return (await discoverActivePlugins({ state }))
    .filter((record) => enabled.has(record.id) && declaresProviders({ manifest: record.manifest }))
    .map((record) => ({ pluginId: record.id, providers: record.manifest!.contributes!.providers! }));
}

export async function loadProviderPlugins<E, O>({ state, pluginIds }: RuntimeArgs<E, O> & { pluginIds: readonly string[] }, options: { timeoutMs?: number } = {}): Promise<readonly string[]> {
  const wanted = new Set(pluginIds);
  if (wanted.size === 0) return [];
  await prepareBootBundles({ state });
  const enabled = await enabledPluginIds({ state });
  const loaded: string[] = [];
  for (const record of await discoverActivePlugins({ state })) {
    if (!wanted.has(record.id) || !enabled.has(record.id) || !declaresProviders({ manifest: record.manifest })) continue;
    try {
      // Normal boot may already have attached this provider generation.
      if (state.loadedVersions.get(record.id) !== record.version) {
        await attachProviderWithin({ state, record, timeoutMs: options.timeoutMs ?? 10_000 });
      }
      loaded.push(record.id);
    } catch (error) {
      warnPluginRuntimeFailure({ state, failure: error, step: "Load provider plugin", message: `provider plugin '${record.id}' failed to load. Its provider remains unavailable.` });
    }
  }
  return loaded;
}
