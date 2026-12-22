/** Extracted from the host plugin lifecycle. Effects are supplied per host context. */
import { readContained } from "./skill-file-reader.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createActivationModule } from "./activation.js";
import { createInstalledListingModule } from "./installed-listing.js";
import type { InstalledAgentPluginState } from "./installed-state.js";
import { PackagePathViolation } from "./package-paths.js";
import { createPackagePathsModule } from "./package-paths.js";
import type { AgentPluginLifecyclePorts } from "./ports.js";

/**
 * @file The shared trust gate for plugin-contributed files that core reads or runs: deploy targets
 * (`features/deployments/deploy-targets/registry.ts`), deploy-config generators, credential
 * scheme rules, mail adapters (`packages/agent-plugins/src/lifecycle/mail/contribution.ts`) and git-host providers
 * (`features/source-control/provider-registry.ts`). One place decides which installed Agent Plugin packages core may take a contribution
 * from, so every seam applies the same rules.
 *
 * A plugin opts in to a seam by shipping that seam's file at its package root (e.g.
 * a host-supplied deploy-target descriptor filename). {@link findTrustedPluginPackages} judges each package that ships it
 * against the gates:
 * 1. ACTIVE by the fail-closed reader (`resolveAgentPluginActivation`) when the seam asks for it
 *    (`requireActive`). An unreadable activation record refuses rather than reading as consent. A
 *    data-only seam may skip this gate; its own file header must say why.
 * 2. Its installed digest is the one `bundled-digests.json` records for it, the build's own seed.
 *    An operator-installed package, or a tampered copy under a bundled id, never contributes
 *    (owner decision 2026-09-29: third-party contributions come later). Always applied.
 *
 * {@link importContainedModule} is the third gate for seams that run code: the module path must
 * resolve inside the package root on disk (`assertContainedOnDisk`) and end in `.mjs` (the caller's
 * descriptor parser checks the extension), so no `package.json` above the install directory can make
 * Node read it as CommonJS.
 *
 * Failure isolation: a refused package comes back as a refusal verdict, never thrown. Only a filesystem
 * fault listing the workspace's package directory itself propagates.
 *
 * Architectural role: `features/agent-plugins` capability. Depends only on this feature's own
 * install, activation and path modules; the seams depend on it, nothing here names one.
 */
/** A package a seam may read: whose it is and where its files live. */
export interface TrustedPluginPackage {
  readonly pluginId: string;
  readonly packageRoot: string;
  /** Only active bundled verdicts can supply executable page assets. */
  readonly readPageText?: (input: { readonly filename: string }) => Promise<string>;
  /** The checked revision, for a versioned page-file address. Active verdicts only; not serialized. */
  readonly archiveDigest?: string;
}

export interface TrustedPluginPackagesQuery {
  readonly workspaceId: string;

  /** The file a plugin ships at its root to opt in to this seam. */
  readonly filename: string;
  readonly fallbackFilename?: string;

  /** Plural noun for refusal text, e.g. `"deploy targets"`: "deploy targets from 'x' were not loaded: …". */
  readonly contribution: string;

  /** Apply the activation gate (see this file's header, gate 1). */
  readonly requireActive: boolean;

  /** Judge only this installed plugin; no other plugin's package is read. */
  readonly pluginId?: (string) | undefined;

  /** Return verdicts sorted by plugin id instead of installed order. */
  readonly orderByPluginId?: (boolean) | undefined;

  /** What `listInstalledAgentPluginsWithState` just returned for this workspace, to judge those
   *  packages without listing the disk again. Activation is still read now. Anything else (a copy,
   *  a narrowed result, another workspace's) is ignored and the disk is listed. */
  readonly listed?: readonly InstalledAgentPluginState[] | undefined;

  /** Hears each package the activation gate skips as switched off, e.g. to read its seam file as
   *  data and name the plugin in a refusal. Never called without `requireActive`. */
  readonly onInactive?: ((required: { readonly plugin: TrustedPluginPackage }) => Promise<void>) | undefined;
}

/** One installed package that ships the seam's file: trusted, or refused with the full refusal line.
 *  Returned in installed order (or plugin-id order, see `orderByPluginId`) so a seam that interleaves its own per-package refusals keeps them in
 *  the same order as the gate's. */
export type TrustedPluginVerdict = { readonly trusted: TrustedPluginPackage } | { readonly refusal: string };

function createTrustedPluginReaders({ assertContainedOnDisk, readFile }: {
  assertContainedOnDisk: ReturnType<typeof createPackagePathsModule>["assertContainedOnDisk"];
  readFile: AgentPluginLifecyclePorts["filesystem"]["readFile"];
}) {
  /** Reads one file at a trusted package's root as UTF-8. @complexity O(n) in the file size. */
  async function readTrustedPluginFile(plugin: TrustedPluginPackage, filename: string): Promise<string> {
    const absolute = await assertContainedOnDisk(plugin.packageRoot, filename);
    return readFile(absolute, "utf8");
  }

  /**
 * Imports one module from a trusted package after the containment check. Returns the module's
 * default export, or the refusal reason. The caller validates the export's shape.
 *
 * @complexity One `realpath` walk plus one dynamic import (cached by Node per file URL).
 */
  async function importContainedModule(plugin: TrustedPluginPackage, modulePath: string): Promise<{ readonly exported: unknown } | string> {
    let resolved: string;
    try {
      resolved = await assertContainedOnDisk(plugin.packageRoot, modulePath);
    } catch (error) {
      if (error instanceof PackagePathViolation) return `module path '${modulePath}' escapes the plugin root`;
      throw error;
    }
    try {
      const imported = (await import(pathToFileURL(resolved).href)) as { readonly default?: unknown };
      return { exported: imported.default };
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  return { readTrustedPluginFile, importContainedModule };
}

// Keep the capability out of serialized verdicts. Bind it to the checked root
// so mutating a returned object cannot redirect later asset reads.
function admitPage(
  plugin: TrustedPluginPackage,
  active: boolean,
  ports: AgentPluginLifecyclePorts,
  archiveDigest: string,
) {
  if (!active) return plugin;
  const { packageRoot } = plugin;
  const { assertContainedOnDisk } = createPackagePathsModule(ports);
  Object.defineProperty(plugin, "archiveDigest", { value: archiveDigest });
  return Object.defineProperty(plugin, "readPageText", {
    value: async ({ filename }: { filename: string }) => {
      const absolute = await assertContainedOnDisk(packageRoot, filename);
      const result = await readContained(ports.filesystem, absolute);
      if ("refusal" in result) throw new Error("Plugin file refused");
      return result.text;
    },
  });
}

function buildModule(ports: AgentPluginLifecyclePorts) {
  const readFile = ports.filesystem.readFile.bind(ports.filesystem);
  const { resolveAgentPluginActivation } = createActivationModule(ports);
  const { assertContainedOnDisk } = createPackagePathsModule(ports);
  const { readInstalledListing, keptListing } = createInstalledListingModule(ports);
  /** The listing the caller was handed, or a fresh one, narrowed and ordered as the query asks. */
  async function installedFor(query: TrustedPluginPackagesQuery, workspaceRoot: string) {
    const { bundled, installed } = keptListing(query.listed, workspaceRoot)
      ?? await readInstalledListing(workspaceRoot, { pluginId: query.pluginId });
    const wanted = installed.filter(plugin => query.pluginId === undefined || plugin.pluginId === query.pluginId);
    if (query.orderByPluginId) wanted.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
    return { bundled, installed: wanted };
  }
  /**
 * A verdict for every installed package in this workspace that ships `query.filename`, in
 * installed order (bundled digests preferred when a plugin has more than one installed digest).
 * A switched-off plugin is skipped silently (only `onInactive` hears it); every other refusal is reported.
 *
 * @throws Nothing for a plugin-level fault; only a filesystem fault listing the workspace's package
 * directory itself propagates.
 * @complexity O(p) installed plugins, one activation read each for a plugin that ships the file.
 */
  async function findTrustedPluginPackages(query: TrustedPluginPackagesQuery): Promise<readonly TrustedPluginVerdict[]> {
    const layout = ports.layout.forWorkspace({ workspaceId: query.workspaceId });
    const { bundled, installed } = await installedFor(query, layout.root);

    const verdicts: TrustedPluginVerdict[] = [];
    for (const plugin of installed) {
      if (!plugin.files.includes(query.filename) && !plugin.files.includes(query.fallbackFilename ?? query.filename)) continue;
      const refusal = await trustRefusal(query, plugin, bundled.get(plugin.pluginId), layout.root);
      const trusted = { pluginId: plugin.pluginId, packageRoot: plugin.packageRoot };
      if (refusal === null) verdicts.push({ trusted: admitPage(trusted, query.requireActive, ports, plugin.archiveDigest) });
      else if (refusal === "inactive") await query.onInactive?.({ plugin: trusted });
      else verdicts.push({ refusal: `${query.contribution} from '${plugin.pluginId}' were not loaded: ${refusal}` });
    }
    return verdicts;
  }

  /** Why one installed package may not contribute (`"inactive"` = skip silently), or `null` when it may.
 *  @complexity O(1) beyond one activation read. */
  async function trustRefusal(
    query: TrustedPluginPackagesQuery,
    plugin: { readonly pluginId: string; readonly archiveDigest: string },
    bundledDigest: string | undefined,
    workspaceRoot: string
  ): Promise<string | null> {
    if (query.requireActive) {
      const activation = await resolveAgentPluginActivation(workspaceRoot, plugin.pluginId);
      if (activation.verdict === "inactive") return "inactive";
      if (activation.verdict === "undetermined") return `its activation could not be read (${activation.reason})`;
    }
    if (bundledDigest !== plugin.archiveDigest) {
      return `only plugins shipped with ${ports.productName} may add ${query.contribution} (installed digest ${plugin.archiveDigest.slice(0, 12)} is not the one this build shipped)`;
    }
    return null;
  }

  return { findTrustedPluginPackages, ...createTrustedPluginReaders({ assertContainedOnDisk, readFile }) };
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one state/queue instance per injected host context. */
export function createTrustedPluginFilesModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}
