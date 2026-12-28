/** Deprecated re-export: import these from `@jini-ai/core/contracts/site/agent-plugins-lifecycle`; removed at the next major. */
export type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort, AgentPluginArchiveReaderPort as ArchiveReaderPort, InstalledAgentPluginSkill, InstalledAgentPlugin, AgentPluginLayout, AgentPluginLayoutPort, AgentPluginWorkspaceLayout, SetAgentPluginEnabledInput, SetAgentPluginEnabledResult, UninstallAgentPluginRequired, UninstallAgentPluginOptional, UninstallAgentPluginResult, AgentPluginUninstallPreview } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";
export * from '../core/update-plan.js';
export { AgentPluginUpdateError } from '../core/update-error.js';
export type { UpdateAgentPluginRequired, UpdateAgentPluginResult } from './update.js';
import { createUpdateModule } from './update.js';
export * from './compatibility.js';
export { AgentPluginHostIncompatibleError } from '../core/host-incompatible-error.js';
export * from './automatic-use.js';
export * from './bundled-file-policy.js';
import { createPersistentStateModule } from "./persistent-state.js";
import { fetchAgentPluginArchive, maxAgentPluginArchiveBytes } from './fetch-archive.js';
import type { FetchAgentPluginArchiveOptional } from './fetch-archive.js';
import { createSeedBundledModule } from './seed-bundled.js';
import { createRetireBundledModule } from './retire-bundled.js';
import { createActivationModule } from './activation.js';
import { createBundledDigestsModule } from './bundled-digests.js';
import { createBundledSourceArchiveModule } from './bundled-source-archive.js';
import type { PackAgentPluginDirectoryOptional } from './bundled-source-archive.js';
import { createCapabilityProjectionModule } from './capability-projection.js';
import { createInstallModule, type AgentPluginBatchInstall } from './install.js';
import { readAgentPluginArchiveIdentity, type ReadAgentPluginArchiveIdentityRequired } from './archive-identity.js';
import { createInstallFromUrlModule } from './install-from-url.js';
import { createPluginResourceReader } from './plugin-resource.js';
import { createPackagePathsModule } from './package-paths.js';
import { createResolveAgentPluginRefsModule } from './resolve-agent-plugin-refs.js';
import { createSearchModule } from './search.js';
import { createSetEnabledModule } from './set-enabled.js';
import { createInstalledStateModule } from './installed-state.js';
import { createTrustedPluginFilesModule } from './trusted-plugin-files.js';
import { createPluginContributionLoader } from './contribution-loader.js';
import { createUninstallModule } from './uninstall.js';
import type { AgentPluginLifecyclePorts, AgentPluginLifecycleRequired, AgentPluginLifecycleOptional } from './ports.js';
import type { InstalledDigestIdentity } from './bundled-digests.js';

export type { SeededAgentPluginOutcome, SeedBundledAgentPluginsRequired, SeedBundledAgentPluginsOptional, SeedBundledAgentPluginsResult, PackingForSource } from './seed-bundled.js';
export type { RetireBundledAgentPluginsRequired, RetireBundledAgentPluginsOptional, RetiredAgentPluginOutcome, RetiredAgentPluginSuccessorOutcome } from './retire-bundled.js';
export * from './ports.js';
export { BROWSER_DRIVER_CAPABILITY, providesBrowserDriver } from './browser-driver.js';
export type { PluginResourceRequest } from './plugin-resource.js';
export { createSkillFileReader } from './skill-file-reader.js';
export type { SkillFileReader, SkillFileResult } from './skill-file-reader.js';
export * from './layout.js';
export * from './manifest.js';
export * from './fetch-archive.js';
export * from './mcp-provisioning.js';
export * from './contribution-loader.js';
export * from './provider-contribution.js';
export { createAgentPluginActivations, ACTIVATIONS_FILENAME, ACTIVATIONS_LOCK_FILENAME, AgentPluginActivationsBusyError, AgentPluginActivationsUnreadableError } from './activation.js';
export { SCOPE_ACTIVATIONS_FILENAME, AgentPluginScopeActivationsUnreadableError } from './scope-activation.js';
export type { AgentPluginScopeOffRecord } from './scope-activation.js';
export { BUNDLED_DIGESTS_FILENAME } from './bundled-digests.js';
export { AgentPluginInstallError } from '../core/install-errors.js';
export { PackagePathViolation } from './package-paths.js';
export { AgentPluginNotInstalledError } from './set-enabled.js';
export type { SetAgentPluginsEnabledInput, SetAgentPluginsEnabledOutcome } from './set-enabled.js';
export type { InstalledAgentPluginState, InstalledAgentPluginName, InstalledAgentPluginQuery } from './installed-state.js';
export { AgentPluginNotFoundError, AgentPluginNotUninstallableError, AgentPluginChangedSincePreviewError } from './uninstall.js';
export type { AgentPluginOrigin, AgentPluginActivationRecord, AgentPluginActivations, AgentPluginActivationVerdict, SetAgentPluginActivationRequired, SetAgentPluginActivationOptional, BundledAgentPluginEnableOutcome, DeleteAgentPluginActivationRequired, SetScopeAgentPluginEnabledRequired } from './activation.js';
export type { BundledAgentPluginDigests, SeededBundledAgentPluginDigest, InstalledDigestIdentity } from './bundled-digests.js';
export type { PackedAgentPluginArchive, PackAgentPluginDirectoryOptional } from './bundled-source-archive.js';
export type { InstallAgentPluginRequired, InstallAgentPluginOptional, AgentPluginBatchInstall } from './install.js';
export type { ReadAgentPluginArchiveIdentityRequired, AgentPluginArchiveIdentity } from './archive-identity.js';
export type { AgentPluginIdentityAdmission } from './ports.js';
export type { AgentPluginInstallErrorCode } from '../core/install-errors.js';
export type { AgentPluginIntegrity, AgentPluginReleaseAdmitter, InstallAgentPluginFromUrlRequired, InstallAgentPluginFromUrlOptional, InstalledAgentPluginFromUrl } from './install-from-url.js';
export type { AgentPluginDeliveryMode, AgentPluginSkillRequest, ResolveAgentPluginRefsResult } from './resolve-agent-plugin-refs.js';
export type { StagedTree } from './uninstall.js';
export type { TrustedPluginPackage, TrustedPluginPackagesQuery, TrustedPluginVerdict } from './trusted-plugin-files.js';
export type { AgentPluginSearchSkill, AgentPluginSearchCandidate, AgentPluginSearchMatch } from './search.js';

/** The per-context sibling modules the lifecycle surface is assembled from. */
function buildLifecycleModules(context: AgentPluginLifecyclePorts) {
  const activation = createActivationModule(context);
  const digests = createBundledDigestsModule(context);
  const archive = createBundledSourceArchiveModule(context);
  const capabilities = createCapabilityProjectionModule(context);
  const install = createInstallModule(context);
  const fromUrl = createInstallFromUrlModule(context);
  const paths = createPackagePathsModule(context);
  const refs = createResolveAgentPluginRefsModule(context);
  const search = createSearchModule(context);
  const enabled = createSetEnabledModule(context);
  const trusted = createTrustedPluginFilesModule(context);
  const contributions = createPluginContributionLoader({
    findPackages: input => trusted.findTrustedPluginPackages(input),
    readFile: ({ plugin, filename }) => trusted.readTrustedPluginFile(plugin, filename),
    importModule: ({ plugin, modulePath }) => trusted.importContainedModule(plugin, modulePath),
  });
  const uninstall = createUninstallModule(context);
  return { activation, digests, archive, capabilities, install, fromUrl, paths, refs, search, enabled, trusted, contributions, uninstall };
}

type LifecycleModules = ReturnType<typeof buildLifecycleModules>;

/** One slice of the lifecycle's public surface, bound to its host context and sibling modules. */
function lifecycleCoreFacade(context: AgentPluginLifecyclePorts, modules: LifecycleModules) {
  const { activation, digests, install, fromUrl, enabled } = modules;
  return {
    fetchAgentPluginArchive: (input: { readonly url: string }, optional: FetchAgentPluginArchiveOptional = {}) => fetchAgentPluginArchive({ ...input, fetch: context.fetch, outboundGuard: context.outboundGuard }, optional),
    maxAgentPluginArchiveBytes,
    seedBundledAgentPlugins: createSeedBundledModule(context).seedBundledAgentPlugins,
    retireBundledAgentPlugins: createRetireBundledModule(context).retireBundledAgentPlugins,
    reconcileAgentPluginActivation: activation.reconcileAgentPluginActivation,
    setAgentPluginActivation: activation.setAgentPluginActivation,
    recordBundledAgentPluginIfAbsent: activation.recordBundledAgentPluginIfAbsent,
    enableBundledAgentPluginUnlessOperatorDisabled: activation.enableBundledAgentPluginUnlessOperatorDisabled,
    deleteAgentPluginActivation: activation.deleteAgentPluginActivation,
    readScopeDisabledPlugins: activation.readScopeDisabledPlugins,
    setScopeAgentPluginEnabled: activation.setScopeAgentPluginEnabled,
    recordBundledAgentPluginDigests: (input: { readonly workspaceRoot: string; readonly seeded: Parameters<typeof digests.recordBundledAgentPluginDigests>[0]['seeded'] }, optional: { readonly now?: (required: Record<string, never>) => Date } = {}) => digests.recordBundledAgentPluginDigests({ ...input, ...optional }),
    removeBundledAgentPluginDigest: digests.removeBundledAgentPluginDigest,
    installAgentPlugin: install.installAgentPlugin,
    /** Installs many packages with one installed-identity read. The workspace's identity lock is
     * held until `run` settles, so `run` installs through `install` and must not call
     * `installAgentPlugin` itself. Each install succeeds or fails on its own. */
    installAgentPluginBatch: <T>(input: { readonly layout: Parameters<typeof install.installAgentPlugin>[0]['layout']; readonly workspaceId: string; readonly run: (install: AgentPluginBatchInstall) => Promise<T> }) =>
      install.withInstallBatch(input.layout.forWorkspace({ workspaceId: input.workspaceId }).root, input.run),
    readAgentPluginArchiveIdentity: (required: ReadAgentPluginArchiveIdentityRequired) => readAgentPluginArchiveIdentity({ ports: context, required }),
    installAgentPluginFromUrl: fromUrl.installAgentPluginFromUrl,
    setAgentPluginEnabled: enabled.setAgentPluginEnabled,
    setAgentPluginsEnabled: enabled.setAgentPluginsEnabled,
    ...createInstalledStateModule(context),
  };
}

/** One slice of the lifecycle's public surface, bound to its host context and sibling modules. */
function lifecycleActivationFacade(context: AgentPluginLifecyclePorts, modules: LifecycleModules) {
  const { activation, digests, trusted, uninstall } = modules;
  return {
    findTrustedPluginPackages: (input: Omit<Parameters<typeof trusted.findTrustedPluginPackages>[0], 'orderByPluginId' | 'onInactive' | 'listed'>, optional: Pick<Parameters<typeof trusted.findTrustedPluginPackages>[0], 'orderByPluginId' | 'onInactive' | 'listed'> = {}) => trusted.findTrustedPluginPackages({ ...input, ...optional }),
    previewAgentPluginUninstall: uninstall.previewAgentPluginUninstall,
    uninstallAgentPlugin: uninstall.uninstallAgentPlugin,
    stageForRemoval: (input: { readonly packagesDir: string; readonly packageRoot: string }, _optional: Record<string, never> = {}) => uninstall.stageForRemoval(input.packagesDir, input.packageRoot),
    restoreStagedTrees: (input: { readonly staged: Parameters<typeof uninstall.restoreStagedTrees>[0]; readonly cause: unknown }, _optional: Record<string, never> = {}) => uninstall.restoreStagedTrees(input.staged, input.cause),
    removeFrozenPackageTree: (input: { readonly root: string }, _optional: Record<string, never> = {}) => uninstall.removeFrozenPackageTree(input.root),
    isAgentPluginActive: (input: { readonly activations: Parameters<typeof activation.isAgentPluginActive>[0]; readonly pluginId: string }) => activation.isAgentPluginActive(input.activations, input.pluginId),
    filterActiveAgentPlugins: <T>(input: { readonly activations: Parameters<typeof activation.isAgentPluginActive>[0]; readonly items: readonly T[]; readonly pluginIdOf: (required: { readonly item: T }) => string }) => activation.filterActiveAgentPlugins(input.activations, input.items, item => input.pluginIdOf({ item })),
    readAgentPluginActivations: (input: { readonly workspaceRoot: string }) => activation.readAgentPluginActivations(input.workspaceRoot),
    assertAgentPluginActivationsWritable: (input: { readonly workspaceRoot: string }) => activation.assertAgentPluginActivationsWritable(input.workspaceRoot),
    isAgentPluginRecordedAsBundled: (input: { readonly workspaceRoot: string; readonly pluginId: string }) => activation.isAgentPluginRecordedAsBundled(input.workspaceRoot, input.pluginId),
    resolveAgentPluginActivation: (input: { readonly workspaceRoot: string; readonly pluginId: string; readonly pluginScope?: string | undefined }) => activation.resolveAgentPluginActivation(input.workspaceRoot, input.pluginId, input.pluginScope),
    normalizeActivations: (input: { readonly value: unknown }) => activation.normalizeActivations(input.value),
    readBundledAgentPluginDigests: (input: { readonly workspaceRoot: string }) => digests.readBundledAgentPluginDigests(input.workspaceRoot),
    normalizeBundledDigests: (input: { readonly value: unknown }) => digests.normalizeBundledDigests(input.value),
  };
}

/** One slice of the lifecycle's public surface, bound to its host context and sibling modules. */
function lifecycleInstallFacade(context: AgentPluginLifecyclePorts, modules: LifecycleModules) {
  const { digests, capabilities, paths, refs, search, trusted } = modules;
  return {
    preferBundledAgentPluginDigests: <T extends InstalledDigestIdentity>(input: { readonly installed: readonly T[]; readonly bundled: Parameters<typeof digests.preferBundledAgentPluginDigests>[1] }) => digests.preferBundledAgentPluginDigests(input.installed, input.bundled),
    normalizePackageEntryPath: (input: { readonly rawEntryPath: string }) => paths.normalizePackageEntryPath(input.rawEntryPath),
    assertContainedOnDisk: (input: { readonly packageRoot: string; readonly entryPath: string }) => paths.assertContainedOnDisk(input.packageRoot, input.entryPath),
    classifyAgentPluginMcpServerTrust: (input: { readonly server: Parameters<typeof capabilities.classifyAgentPluginMcpServerTrust>[0] }, _optional: Record<string, never> = {}) => capabilities.classifyAgentPluginMcpServerTrust(input.server),
    readInstalledSkillMarkdown: (input: { readonly packageRoot: string; readonly skillPath: string }) => capabilities.readInstalledSkillMarkdown(input.packageRoot, input.skillPath),
    readPluginResource: createPluginResourceReader(context),
    readInstalledSkillFile: capabilities.readInstalledSkillFile,
    readInstalledMcpServerIds: (input: { readonly packageRoot: string }) => capabilities.readInstalledMcpServerIds(input.packageRoot),
    readInstalledMcpServers: (input: { readonly packageRoot: string }) => capabilities.readInstalledMcpServers(input.packageRoot),
    resolveAgentPluginRefs: refs.resolveAgentPluginSelection,
    pluginMemory: (input: { readonly workspaceId: string; readonly pluginId: string }) => createPersistentStateModule(context).memory({
      workspaceRoot: context.layout.forWorkspace({ workspaceId: input.workspaceId }).root, pluginId: input.pluginId,
    }),
    migratePluginLayout: (input: { readonly workspaceId: string }) => createPersistentStateModule(context).migrate({
      workspaceRoot: context.layout.forWorkspace({ workspaceId: input.workspaceId }).root,
    }),
    listInstalledPlugins: (input: { readonly workspaceRoot: string }, optional: Parameters<typeof refs.listInstalledPlugins>[1] = {}) => refs.listInstalledPlugins(input.workspaceRoot, optional),
    isInstalledDigestPresent: (input: { readonly packagesDir: string; readonly archiveDigest: string }) => refs.isInstalledDigestPresent(input.packagesDir, input.archiveDigest),
    rankInstalledAgentPlugins: (input: { readonly query: string; readonly candidates: Parameters<typeof search.rankInstalledAgentPlugins>[1]; readonly limit: number }, optional: { readonly automatic?: boolean } = {}) => search.rankInstalledAgentPlugins(input.query, input.candidates, input.limit, optional.automatic),
    readTrustedPluginFile: (input: { readonly plugin: Parameters<typeof trusted.readTrustedPluginFile>[0]; readonly filename: string }) => trusted.readTrustedPluginFile(input.plugin, input.filename),
  };
}

/** One slice of the lifecycle's public surface, bound to its host context and sibling modules. */
function lifecycleQueryFacade(context: AgentPluginLifecyclePorts, modules: LifecycleModules) {
  const { archive, install, trusted } = modules;
  return {
    importContainedModule: (input: { readonly plugin: Parameters<typeof trusted.importContainedModule>[0]; readonly modulePath: string }) => trusted.importContainedModule(input.plugin, input.modulePath),
    maxAgentPluginInstallArchiveBytes: (_input: Record<string, never>) => install.maxAgentPluginInstallArchiveBytes(),
    indexInstalledRoot: (input: { readonly packageRoot: string; readonly archiveDigest: string }) => install.indexInstalledRoot(input.packageRoot, input.archiveDigest),
    packAgentPluginDirectory: (input: { readonly sourceDir: string }, optional: PackAgentPluginDirectoryOptional = {}) => archive.packAgentPluginDirectory(input.sourceDir, optional),
    createBundledSourceArchiveReader: (_input: Record<string, never>) => archive.createBundledSourceArchiveReader(),
  };
}

/** One host context owns queues and effects. Keep this object and its ports stable for its lifetime.
 * Installation/activation and MCP provisioning are separate operations: the host explicitly wires
 * provisioning using the exported helpers, with its own retry/recovery policy. */
export function createAgentPluginLifecycle(required: AgentPluginLifecycleRequired, optional: AgentPluginLifecycleOptional = {}) {
  const context: AgentPluginLifecyclePorts = Object.keys(optional).length ? { ...required, ...optional } : required;
  if (!context.productName.trim() || !context.extensionNamespace.trim() || !context.bundledArchiveMagic) {
    throw new Error('productName, extensionNamespace and bundledArchiveMagic are required');
  }
  if (context.deliveryMode !== 'inject' && context.deliveryMode !== 'pointer') throw new Error('Invalid deliveryMode');
  const modules = buildLifecycleModules(context);
  return {
    ...createUpdateModule(context),
    ...modules.contributions,
    ...lifecycleCoreFacade(context, modules),
    ...lifecycleActivationFacade(context, modules),
    ...lifecycleInstallFacade(context, modules),
    ...lifecycleQueryFacade(context, modules),
  };
}

export { projectAgentPluginSearchPage, type AgentPluginDiscoveryMatch, type AgentPluginDiscoveryPage } from './search-projection.js';
export { agentVisiblePluginCandidate } from './search-projection.js';
export { createVersionedPluginActivationReader, type PluginActivationReaderPorts } from './activation-reader.js';
export { planAgentPluginToolGrant, type AgentPluginToolGrant, type AgentPluginDeclaredTools } from './enable-grants.js';
export * from './plugin-stdio.js';
export * from './plugin-stdio-server.js';
export * from './service-contribution.js';
export * from './channel-services.js';
export { bindChannelTasks, type ChannelTaskPorts } from './channel-tasks.js';
