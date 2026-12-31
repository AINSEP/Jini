import { translatePackage } from "./external-layout.js";
import { resolveAgentPluginLifecycleNamespace } from '../core/identity-namespace.js';
import { isUnreadableFault, listInstalledPackageRoots, type InstalledPackageRoot } from "./installed-package-roots.js";
import { createUninstallModule } from "./uninstall.js";
import { AgentPluginInstallError } from "../core/install-errors.js";
import { createInstalledIndexCache } from "./installed-index-cache.js";
import { createInstalledPackageIndex } from "./installed-package-index.js";
import { decidePublisherNotice, publisherReceiptPath, writePublisherReceipt } from "./publisher-change.js";
import { readPluginIdentity, assertPluginIdentityAvailable } from "@jini-ai/core/plugin-directory";
/**
 * @file `installAgentPlugin()` — content-addressed, adversarially-hardened extraction of one Agent
 * Plugin (agent-plugins.org) archive into one workspace's own `AgentPluginWorkspaceLayout.packages`.
 *
 * This is the highest-risk unit in the whole feature. Extraction is where containment actually
 * breaks — everything downstream (capability projection, a future MCP admission gate) trusts that a
 * "package root" is exactly the bytes the archive declared, laid out exactly where the archive said,
 * with nothing outside it touched. Two independently-cited attack classes drive the checks here:
 *
 * - **Zip-slip / archive-extraction path traversal** (Snyk's zip-slip research; JFrog's
 *   `mholt/archiver` writeup; the `node-tar` GHSA-8qq5-rm4j-mr97 advisory) has two vectors: a
 *   crafted entry NAME containing `../` (caught by {@link normalizePackageEntryPath}'s lexical
 *   check), and a crafted SYMLINK entry whose target a later, innocent-looking entry name walks
 *   through. The convergent ecosystem fix for the second vector — and the one this module takes — is
 *   to refuse symlink entries outright rather than attempt to validate where they point: a plugin
 *   has no legitimate reason to ship a symlink inside its own package, and the Agent Plugins spec's
 *   own path-safety clause only ever promises symlinks MAY resolve inside the root, never that a
 *   client must accept one.
 * - **Decompression bombs**, in both the classic "one file lies about its size" shape (caught by
 *   bounding bytes actually observed leaving `openReadStream()`, not the archive's own declared
 *   size) and the "many small files" shape (caught by a running total across the whole archive).
 *
 * Why this is a SEPARATE format from the host runtime-plugin format's loader (`packages/plugins/src/host/node/loader.ts`), not a
 * shared one: verified against that file directly. `loadPlugin()`'s BR-01 pipeline requires
 * `manifest.integrity` (a per-file SHA-256 map), `manifest.sdkRange` checked against a runtime
 * the host plugin SDK version, and a `server/index.mjs` ESM entry point it `import()`s. An Agent Plugin has
 * none of those — no integrity map, no SDK range, no single entry point, and (per this feature's own
 * FINAL decision) no code the host ever imports or executes at all in v1: Skills are markdown read for
 * context injection, and MCP servers are preview-only (`capability-projection.ts`). Adapting Agent
 * Plugins into `loadPlugin()`'s pipeline would mean inventing values for fields the open standard
 * does not define, which is precisely the "package format vs. execution/trust model" conflation this
 * feature's own owner-locked decisions (see `CTX-AGENTPLUGINS-2026-08-12.md` F2) rule out.
 *
 * Why the archive itself is a `ArchiveReaderPort`, not a concrete zip/tar library call: this
 * codebase's own port+adapter discipline (`packages/mcp/src/federation/ports.ts`'s `McpSessionPort`/
 * `McpStdioChannel` split is the direct precedent) — and, concretely, no zip/tar dependency exists
 * in this repo's `package.json` today. Choosing and vetting one (license, maintenance, streaming
 * support) is a real decision outside a Programmer's scope to make silently; this module declares
 * the seam and is exercised end-to-end by a scripted double, so a real adapter is a pure addition
 * with zero change to the hardening logic here. See the handoff's REMAINING section.
 *
 * Content-addressing (`ws/<workspaceId>/packages/sha256/<archiveDigest>/`): the digest is verified
 * BEFORE extraction ever touches the archive reader, so an install with a mismatched digest never
 * even attempts to unpack — the digest is the trust boundary between "bytes a marketplace claimed"
 * and "bytes this process is willing to run a parser over". A second install of byte-identical
 * content BY THE SAME WORKSPACE is recognized from the digest alone and short-circuits without a
 * second extraction. Deliberately NOT shared across workspaces — see `layout.ts`'s header (owner
 * decision, tenant-grade isolation, 2026-08-12): this function resolves the workspace-scoped layout
 * itself, exactly once, from an instance-level `AgentPluginLayout` plus one `workspaceId` (see the
 * SECURITY note on {@link InstallAgentPluginRequired} below) — the caller is what makes two
 * different workspaces' installs land in disjoint trees, simply by supplying a different
 * `workspaceId` for each; this function's own internal `forWorkspace()` call is what turns that into
 * disjoint, internally-consistent paths.
 *
 * Architectural role:
 * The one place this feature performs filesystem writes for installed package bytes. No network I/O
 * (archive bytes and their expected digest are caller-supplied — see the module header above for why
 * "how does the archive get here" is out of this slice) and no execution of anything extracted.
 */
import { createPersistentStateModule } from "./persistent-state.js";
import { createAgentPluginUpdateStore, settleAgentPluginUpdateJournal } from "./update-store.js";
/** Extracted from the host plugin lifecycle. Effects are supplied per host context. */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import path from "node:path";
import { PackagePathViolation } from "./package-paths.js";
import { createPackagePathsModule } from "./package-paths.js";
import type { AgentPluginLifecyclePorts } from "./ports.js";
import type { AgentPluginLayout, InstalledAgentPlugin } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";
import type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

export { AgentPluginInstallError } from "../core/install-errors.js";
export type { AgentPluginInstallErrorCode } from "../core/install-errors.js";

export interface InstallAgentPluginRequired {
  readonly archive: Uint8Array;

  /** Lowercase hex SHA-256 the caller expects `archive` to hash to — a real marketplace flow would
   * supply this from the server's own metadata; verified here, never trusted from the archive
   * itself. */
  readonly expectedSha256: string;
  readonly archiveReader: AgentPluginArchiveReaderPort;

  /**
   * SECURITY (2026-08-13, security pass Finding 2 — tenant isolation, `ADS-memory/reports/security/
   * 2026-08-13-post-session-security-pass.md`): this field used to be an already-resolved
   * `AgentPluginWorkspaceLayout` (`{ root, packages, staging, pluginDataDir }`) — a plain interface
   * of four independently-typed string/function fields with no tag identifying which workspace it
   * came from. Nothing stopped a caller from hand-assembling one from two DIFFERENT real
   * `forWorkspace()` results (wrong variable capture, a stale cached layout, a future code path that
   * builds one by hand instead of calling `forWorkspace`) — such a value type-checked identically to
   * a correctly-resolved one, and `installAgentPlugin` published into whatever `packages`/`staging`
   * it was handed with no consistency check. Proven at the unit level in `install.unit.test.ts`
   * (a layout stitching workspace A's `root`/`pluginDataDir` onto workspace B's real `packages`/
   * `staging` published into workspace B's real, on-disk store with no error).
   *
   * The fix: `installAgentPlugin` no longer accepts a pre-resolved workspace layout as input AT ALL.
   * It takes the RAW MATERIALS instead — the INSTANCE-level layout (`resolveAgentPluginLayout()`,
   * carries no workspace-scoped path of its own) plus one `workspaceId` — and calls
   * `layout.forWorkspace(workspaceId)` itself, exactly once, internally. There is no longer any
   * `AgentPluginWorkspaceLayout`-shaped parameter here for a caller to stitch fields into: the one
   * and only path from these two inputs to `packages`/`staging`/`pluginDataDir` is the real
   * `forWorkspace()` closure, called atomically, so the four resulting paths can never disagree with
   * each other about which workspace they belong to. Passing a hand-built `{ packages, staging, ... }`
   * literal where this field is expected is now a compile-time type error, not a runtime hazard.
   *
   * `workspaceId` must still come from the authenticated principal's own request context, never
   * derived from `layout` itself (a hand-built or malicious `AgentPluginLayout` could fake a
   * `forWorkspace` implementation identically) — that half of the guarantee is a caller obligation
   * this type cannot enforce, the same way `archiveReader` above is a fully caller-trusted port. What
   * IS closed is the specific, demonstrated bug class: stitching or hand-assembling an
   * already-resolved workspace layout from parts.
   */
  readonly layout: AgentPluginLayout;

  /** The workspace this install is for. Combined with {@link layout} via `layout.forWorkspace(workspaceId)`
   * — see the SECURITY note on {@link layout} above. */
  readonly workspaceId: string;
}

export interface InstallAgentPluginOptional {
  /** Full bounded extraction/validation in staging, with no package or memory publication. */
  readonly previewOnly?: boolean;
  /** Host policy transaction inside the per-plugin lock after validation. Call publish exactly
   * once to install; returning an existing package without calling it is a deduplicated no-op. */
  /** Host policy transaction, called inside the existing per-plugin lock after validation.
   * It must invoke publish exactly once to install. Shared lifecycle counterpart is in chat-tools.jini.patch. */
  readonly publishGuard?: (required: { readonly plugin: InstalledAgentPlugin; readonly publish: () => Promise<InstalledAgentPlugin> }, optional: Record<string, never>) => Promise<InstalledAgentPlugin>;
  /** Default true: an explicit install, update or replace retires this plugin's other revisions.
   * Bundled seeding passes false. A revision's digest names the bytes it was published with, not
   * what is on disk now, and nothing records whether a same-name copy came from an upload, an
   * operator edit or an older build, so a boot-time seed cannot prove a copy is safe to delete.
   * The bundled-digests ledger selects the build's digest instead (owner rule 2026-10-29: other
   * copies are "kept unselected"). */
  readonly pruneSupersededRevisions?: boolean;
}

export const AGENT_PLUGIN_INSTALL_LIMITS = {
  maxArchiveBytes: 32 * 1024 * 1024,
  maxEntries: 4096,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalExtractedBytes: 64 * 1024 * 1024,
} as const;
const LIMITS = AGENT_PLUGIN_INSTALL_LIMITS;

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

type InstalledIdentity = Parameters<typeof assertPluginIdentityAvailable>[0]["installed"][number];

const IDENTITY_READ_ATTEMPTS = 3;
const IDENTITY_READ_RETRY_MS = 50;

/** Retries a read that failed with a fault that may pass. One that keeps failing refuses the
 * install: an identity list with a hole in it would admit a duplicate id. */
async function readForIdentity<T>({ ports, subject, read }: {
  ports: AgentPluginLifecyclePorts;
  subject: string;
  read: () => Promise<T>;
}): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try { return await read(); }
    catch (error) {
      if (!isUnreadableFault(error)) throw error;
      if (attempt === IDENTITY_READ_ATTEMPTS) throw identityUnverifiable({ ports, subject, cause: error });
      await ports.clock.sleep({ ms: IDENTITY_READ_RETRY_MS });
    }
  }
}

function identityUnverifiable({ ports, subject, cause }: { ports: AgentPluginLifecyclePorts; subject: string; cause: unknown }): AgentPluginInstallError {
  const message = `${subject} could not be read (${(cause as NodeJS.ErrnoException).code}), so a duplicate plugin id cannot be ruled out. Nothing was installed. Check the installed plugin files and their permissions, then try again.`;
  ports.onEvent?.({ event: 'agent-plugin-identity-warning', message });
  return new AgentPluginInstallError({ code: 'IDENTITY_UNVERIFIABLE', message }, { cause });
}

/** One installed revision's identity, or undefined for a package that is settled damage. */
async function readInstalledIdentity({ ports, workspaceRoot, root }: {
  ports: AgentPluginLifecyclePorts;
  workspaceRoot: string;
  root: InstalledPackageRoot;
}): Promise<InstalledIdentity | undefined> {
  const manifestPath = path.join(root.packageRoot, 'plugin.json');
  const subject = `Plugin '${root.localId}': its installed plugin.json`;
  await readForIdentity({ ports, subject, read: () =>
    createPersistentStateModule(ports).assertOwnedPath({ workspaceRoot, entryPath: path.relative(workspaceRoot, manifestPath) }) });
  try {
    const raw: Record<string, unknown> = JSON.parse(await readForIdentity({ ports, subject, read: () => ports.filesystem.readFile(manifestPath, 'utf8') }));
    const identity = readPluginIdentity({ manifest: raw, name: root.localId, namespace: resolveAgentPluginLifecycleNamespace({ value: raw, extensionNamespace: ports.extensionNamespace }, { legacyIdentity: ports.legacyIdentity }) });
    return { ...identity, localId: root.localId, family: 'agent-plugin', version: typeof raw.version === 'string' ? raw.version : null, enabled: false };
  } catch (error) {
    if (error instanceof AgentPluginInstallError) throw error;
    // A damaged unrelated install must not block fresh installs or bundled seeding.
    ports.onEvent?.({ event: 'agent-plugin-identity-warning', message: `Plugin '${root.localId}': installed identity manifest is unreadable or invalid; omitted from identity admission.` });
    return undefined;
  }
}

/** Publisher ids are metadata, so every installed revision is checked. The workspace identity
 * lock serializes publications under different local names that could claim the same id. The
 * list is complete or this throws, so a caller may keep it. */
async function readInstalledIdentities({ ports, workspaceRoot }: {
  ports: AgentPluginLifecyclePorts;
  workspaceRoot: string;
}): Promise<InstalledIdentity[]> {
  // Installed roots are canonical paths; compare against the same root even when the host
  // supplied an OS alias (macOS /var -> /private/var). Containment still rejects escaped links.
  workspaceRoot = await ports.filesystem.realpath(workspaceRoot);
  const installed: InstalledIdentity[] = [];
  const roots = await readForIdentity({ ports, subject: 'The installed plugin folders', read: () =>
    listInstalledPackageRoots({ ports, workspaceRoot }, { strict: true }) });
  for (const root of roots) {
    const identity = await readInstalledIdentity({ ports, workspaceRoot, root });
    if (identity) installed.push(identity);
  }
  return installed;
}

function installedIdentity(plugin: InstalledAgentPlugin): InstalledIdentity {
  return { id: plugin.id!, localId: plugin.pluginId, family: 'agent-plugin', version: plugin.version ?? null, enabled: false, keywords: plugin.keywords ?? [], provides: plugin.provides ?? [] };
}

/** Retires only this plugin's superseded revisions after accepted publication, under the same
 * identity/plugin locks. Persistent data, learned facts and notes never enter this operation.
 * Reuse uninstall's frozen-tree staging so an interrupted removal is no longer a live digest.
 * There is no previous-revision rollback slot in this lifecycle; failed publication keeps all
 * prior bytes. Cleanup faults warn without turning an accepted install into a failed install.
 * @complexity O(d + f), d workspace revisions, f files in this plugin's superseded packages.
 */
async function pruneSupersededRevisions({ ports, workspaceRoot, installed }: {
  ports: AgentPluginLifecyclePorts;
  workspaceRoot: string;
  installed: InstalledAgentPlugin;
}): Promise<void> {
  try {
    const removal = createUninstallModule(ports);
    for (const root of await listInstalledPackageRoots({ ports, workspaceRoot }, { pluginId: installed.pluginId })) {
      if (root.archiveDigest === installed.archiveDigest) continue;
      try {
        const staged = await removal.stageForRemoval(path.dirname(root.packageRoot), root.packageRoot);
        await removal.removeFrozenPackageTree(staged.quarantined);
        await ports.filesystem.rm(publisherReceiptPath({ packagesDir: path.dirname(root.packageRoot), archiveDigest: root.archiveDigest }), { force: true });
      } catch {
        ports.onEvent?.({ event: 'agent-plugin-revision-prune-warning', message: `Plugin '${installed.pluginId}': a superseded revision could not be pruned.` });
      }
    }
  } catch {
    ports.onEvent?.({ event: 'agent-plugin-revision-prune-warning', message: `Plugin '${installed.pluginId}': superseded revisions could not be scanned for pruning.` });
  }
}

/** Exposes `LIMITS.maxArchiveBytes` for a caller outside this module — concretely, a test asserting
 * `@jini-ai/agent-plugins/lifecycle`'s fetch cap constant stays pinned to this one. The local fetch-archive.ts fork was deleted; see the package's fetch module
 * for why it duplicates the number instead of importing it (no runtime dependency on `install.ts`);
 * this accessor is what lets a test assert the pairing without either module importing the other. */
function maxAgentPluginInstallArchiveBytes(): number {
  return LIMITS.maxArchiveBytes;
}

/** One install's resolved state, shared by the publish steps below. */
interface InstallScope {
  readonly ports: AgentPluginLifecyclePorts;
  readonly required: InstallAgentPluginRequired;
  readonly optional: InstallAgentPluginOptional;
  readonly workspaceLayout: ReturnType<InstallAgentPluginRequired["layout"]["forWorkspace"]>;
  readonly digest: string;
  readonly indexed: InstalledAgentPlugin;
  readonly extractionRoot: string;
  readonly executablePaths: Awaited<ReturnType<typeof extractEntries>>;
  published: InstalledAgentPlugin | undefined;
  /** Decided before publication, while the revisions being replaced are still in place. */
  publisherNotice?: Awaited<ReturnType<typeof decidePublisherNotice>>;
  /** A batch's admission, which reuses one read; absent uses the host's per-install admission. */
  admit?: AgentPluginLifecyclePorts['identityAdmission'];
}

/** Size and digest gates on the archive bytes before anything touches disk; returns the verified digest. */
export function verifyArchiveBytes({ archive, expectedSha256 }: { archive: Uint8Array; expectedSha256: string }): string {
  if (archive.byteLength > LIMITS.maxArchiveBytes) {
    throw new AgentPluginInstallError({ code: "ARCHIVE_TOO_LARGE", message: `archive is ${archive.byteLength} bytes, over the ${LIMITS.maxArchiveBytes}-byte cap` });
  }
  const digest = sha256(archive);
  if (!SHA256_HEX_PATTERN.test(expectedSha256) || digest !== expectedSha256.toLowerCase()) {
    throw new AgentPluginInstallError({ code: "DIGEST_MISMATCH", message: `archive SHA-256 '${digest}' does not match the expected '${expectedSha256}' — refusing to extract unverified bytes` });
  }
  return digest;
}

/** Creates the workspace root and its owned staging directory. */
async function ensureStagingArea(ports: AgentPluginLifecyclePorts, workspaceLayout: InstallScope["workspaceLayout"]): Promise<void> {
  await ports.filesystem.mkdir(workspaceLayout.root, { recursive: true, mode: 0o700 });
  await createPersistentStateModule(ports).assertOwnedPath({ workspaceRoot: workspaceLayout.root, entryPath: "staging" });
  await ports.filesystem.mkdir(workspaceLayout.staging, { recursive: true, mode: 0o700 });
}

/** Publishes the extracted package at its digest path (creating its owned dirs), reusing identical existing bytes. */
async function publishPackage(scope: InstallScope): Promise<InstalledAgentPlugin> {
  const { ports, workspaceLayout, digest, indexed, extractionRoot, executablePaths } = scope;
  // Layout B needs the manifest id before choosing the package destination. Dedup still
  // skips publication and freezing, after one bounded staging extraction.
  // Owner decision 2026-10-04: learned facts begin empty for each site; author guidance stays
  // in package docs. Package extension files never seed learned memory or the user's notes.
  // Content-addressed dedup, scoped to THIS workspace's own tree (`workspaceLayout` was just
  // resolved above, atomically, from this same `workspaceId`): identical bytes were already
  // extracted, verified, and frozen by a prior install of this same workspace's — never
  // re-extracted for a different workspace, by construction, since a different workspace's
  // `workspaceLayout.packages` is a different path entirely. one bounded staging extraction precedes this check.
  // Publish BEFORE freezing permissions, not after: `ports.filesystem.rename()` moves `extractionRoot` as a single
  // directory-entry operation, and on this filesystem renaming an already-read-only (0o555)
  // directory itself fails EACCES (observed, not merely theoretical — see the regression test this
  // ordering fixed). Freezing after publish also closes a smaller race for free: nothing outside
  // this function can observe the package at its live path while it is still writable, because the
  // live path does not exist until `publish` returns.
  // The manifest identifies the plugin only after bounded staging extraction (Layout B).
  const pluginId = indexed.pluginId;
  const packagesDir = workspaceLayout.pluginPackagesDir({ pluginId });
  await createPersistentStateModule(ports).assertOwnedPath({ workspaceRoot: workspaceLayout.root, entryPath: path.relative(workspaceLayout.root, packagesDir) });
  await ports.filesystem.mkdir(packagesDir, { recursive: true, mode: 0o700 });
  const finalRoot = await createPackagePathsModule(ports).assertContainedOnDisk(packagesDir, digest);
  const notice = scope.publisherNotice;
  if (notice?.keep === false) await writePublisherReceipt({ ports, packagesDir, archiveDigest: digest, change: notice.change });
  await ensurePluginOwnedDirs({ ports, workspaceLayout, pluginId });
  if (await reuseOrSetAsideExisting(ports, { packagesDir, finalRoot, extractionRoot, pluginId })) {
    scope.published = await indexInstalledRoot({ ports, packageRoot: finalRoot, archiveDigest: digest });
    return scope.published;
  }
  await publish({ ports, extractionRoot, finalRoot });
  // Record the identity as soon as the revision is on disk, even if freezing later fails.
  scope.published = { ...indexed, packageRoot: finalRoot, ...(notice?.keep === false && notice.change ? { publisherChange: notice.change } : {}) };
  createInstalledIndexCache(ports).forget(digest);
  await freezeTree({ ports, root: finalRoot, executables: executablePaths });
  return scope.published;
}

/** Creates (owned, 0700) the plugin's data and learned/notes memory directories. */
async function ensurePluginOwnedDirs({ ports, workspaceLayout, pluginId }: {
  ports: AgentPluginLifecyclePorts;
  workspaceLayout: InstallScope["workspaceLayout"];
  pluginId: string;
}): Promise<void> {
  for (const directory of [workspaceLayout.pluginDataDir({ pluginId }),
    workspaceLayout.pluginMemoryDir({ pluginId, kind: 'learned' }),
    workspaceLayout.pluginMemoryDir({ pluginId, kind: 'notes' })]) {
    await createPersistentStateModule(ports).assertOwnedPath({ workspaceRoot: workspaceLayout.root, entryPath: path.relative(workspaceLayout.root, directory) });
    await ports.filesystem.mkdir(directory, { recursive: true, mode: 0o700 });
  }
}

/** Publish under the plugin lock, then prune superseded revisions of the plugin just published. */
function publishWithinPluginLock(scope: InstallScope) {
  const { ports, required, optional, workspaceLayout, indexed } = scope;
  return createPersistentStateModule(ports).withPluginLock({ workspaceRoot: workspaceLayout.root, pluginId: indexed.pluginId, run: async () => {
    // Every install and replacement, not only an update, is a mutation of this plugin: an
    // unfinished update journal refuses it here, under the same plugin lock, because boot
    // recovery removes only the journal's own candidate digest and would otherwise restore the
    // old revision beside whatever this install published.
    // The journal lives under the layout this install was given, the one it publishes into.
    await settleAgentPluginUpdateJournal({ store: createAgentPluginUpdateStore({ ports: { ...ports, layout: required.layout }, workspaceId: required.workspaceId, pluginId: indexed.pluginId }) });
    scope.publisherNotice = await decidePublisherNotice({ ports, workspaceRoot: workspaceLayout.root, candidate: indexed,
      // Quiet: the replaced revision's manifest warnings were reported when it was installed.
      index: root => indexInstalledRoot({ ports: { ...ports, onEvent: () => {} }, ...root }) });
    const installed = await (optional.publishGuard ? optional.publishGuard({ plugin: indexed, publish: () => publishPackage(scope) }, {}) : publishPackage(scope));
    if (scope.published && optional.pruneSupersededRevisions !== false) await pruneSupersededRevisions({ ports, workspaceRoot: workspaceLayout.root, installed: scope.published });
    return installed;
  } });
}

/** Called only while the workspace identity lock is held. */
async function admitAndPublish(scope: InstallScope, installed: InstalledIdentity[]): Promise<InstalledAgentPlugin> {
  const { ports, indexed } = scope;
  const candidate = installedIdentity(indexed);
  try {
    assertPluginIdentityAvailable({ candidate, installed });
  } catch {
    throw new AgentPluginInstallError({ code: 'PLUGIN_ID_CONFLICT', message: 'The publisher-qualified plugin id conflicts with an installed package.' });
  }
  try {
    const admit = scope.admit ?? ports.identityAdmission;
    if (admit) return await admit({ id: candidate.id, localId: candidate.localId, run: () => publishWithinPluginLock(scope) }, {});
    return await publishWithinPluginLock(scope);
  } finally {
    if (scope.published) installed.push(installedIdentity(scope.published));
  }
}

/** Publishes under the identity lock, asking the host's identity admission first when it has one. */
function publishUnderIdentityLock(scope: InstallScope): Promise<InstalledAgentPlugin> {
  const { ports, workspaceLayout: { root: workspaceRoot } } = scope;
  return createPersistentStateModule(ports).withIdentityLock({ workspaceRoot, run: async () =>
    admitAndPublish(scope, await readInstalledIdentities({ ports, workspaceRoot })),
  });
}

/** One install inside a batch. It must not be called after the batch's `run` has settled. */
export type AgentPluginBatchInstall = (required: InstallAgentPluginRequired, optional?: InstallAgentPluginOptional) => Promise<InstalledAgentPlugin>;

/** Keep the identity lock through the batch so an outside install cannot invalidate its snapshot. */
function withInstallBatch<T>({ ports, workspaceRoot, run }: {
  ports: AgentPluginLifecyclePorts;
  workspaceRoot: string;
  run: (install: AgentPluginBatchInstall) => Promise<T>;
}): Promise<T> {
  return createPersistentStateModule(ports).withIdentityLock({ workspaceRoot, run: () => {
    let identities: InstalledIdentity[] | undefined;
    const batch = (admit: AgentPluginLifecyclePorts['identityAdmission']) => run((required, optional = {}) => {
      // The lock and the identity list cover one workspace only.
      if (required.layout.forWorkspace({ workspaceId: required.workspaceId }).root !== workspaceRoot) {
        throw new Error('A batched install must target the workspace its batch was opened for.');
      }
      return installAgentPlugin({ ports, required }, optional, async scope => {
        // A seed pass that reuses every recorded digest needs no identity scan. A scan that fails
        // assigns nothing, so the next install in the pass reads again.
        identities ??= await readInstalledIdentities({ ports, workspaceRoot });
        return admitAndPublish(Object.assign(scope, { admit }), identities);
      });
    });
    return ports.identityAdmissionBatch ? ports.identityAdmissionBatch({ run: batch }, {}) : batch(undefined);
  } });
}

/**
 * Verifies, extracts, and publishes one Agent Plugin archive.
 *
 * @throws {AgentPluginInstallError} For every expected failure — a hostile or malformed archive, a
 * digest mismatch, an invalid manifest. Never partially publishes: any failure after extraction has
 * begun removes the whole staging directory before rethrowing.
 * @complexity O(e) in archive entry count, O(b) in total extracted bytes — both explicitly bounded
 * by {@link LIMITS}, so this function's cost cannot be driven unbounded by a hostile archive.
 */
// The ONE call that turns (instance layout, workspaceId) into real, internally-consistent
// packages/staging/pluginDataDir paths — see the SECURITY note on `InstallAgentPluginRequired.layout`
// above for why this replaces accepting an already-resolved `AgentPluginWorkspaceLayout` directly.
// `forWorkspace` itself still throws for a syntactically invalid `workspaceId`, unchanged.
// Whether this install succeeded (bytes now live at `finalRoot`) or failed, the staging
// transaction directory itself must never be left behind — on success `ports.filesystem.rename` already moved
// `extractionRoot` out of it, so this only ever removes the (now-empty, or failure-abandoned)
// temp directory, never the published package.
async function installAgentPlugin({ ports, required }: {
  ports: AgentPluginLifecyclePorts;
  required: InstallAgentPluginRequired;
}, optional: InstallAgentPluginOptional = {}, publishInstalled = publishUnderIdentityLock): Promise<InstalledAgentPlugin> {
  const { archive, expectedSha256, archiveReader, layout, workspaceId } = required;
  const workspaceLayout = layout.forWorkspace({ workspaceId });
  const digest = verifyArchiveBytes({ archive, expectedSha256 });
  await ensureStagingArea(ports, workspaceLayout);
  await assertEntryCountWithinCap(archiveReader.entries({ archive }));
  const transactionRoot = await ports.filesystem.mkdtemp(path.join(workspaceLayout.staging, "install-"));
  const extractionRoot = path.join(transactionRoot, "root");
  await ports.filesystem.mkdir(extractionRoot, { mode: 0o700 });

  try {
    const executablePaths = await extractEntries({ ports, entries: archiveReader.entries({ archive }), extractionRoot });
    const indexed = await indexInstalledRoot({ ports, packageRoot: extractionRoot, archiveDigest: digest });
    if (optional.previewOnly) return indexed;
    return await publishInstalled({ ports, required, optional, workspaceLayout, digest, indexed, extractionRoot, executablePaths, published: undefined });
  } finally {
    await ports.filesystem.rm(transactionRoot, { recursive: true, force: true });
  }
}

/** Reads an extracted or installed package root into its indexed plugin record. */
function indexInstalledRoot({ ports, packageRoot, archiveDigest }: {
  ports: AgentPluginLifecyclePorts;
  packageRoot: string;
  archiveDigest: string;
}) {
  return createInstalledPackageIndex({ ports }).indexInstalledRoot({ packageRoot, archiveDigest });
}

/**
 * Whether `finalRoot` already holds exactly the verified bytes in `extractionRoot`, so the install
 * can deduplicate. A digest directory's NAME is only a claim: an operator with shell access can
 * edit it in place ({@link freezeTree} is not a security boundary), and the ledger and the
 * contribution trust gate check digest identity only — so reuse without comparing bytes would
 * keep edited executable modules selected as shipped code. A mismatched copy is renamed aside
 * under a non-digest name (kept for the operator, never indexed or selected) and `false` tells the
 * caller to publish the pristine bytes in its place.
 * @complexity O(f + b) in the file count and bytes of the two trees.
 */
async function reuseOrSetAsideExisting(ports: AgentPluginLifecyclePorts,
  { packagesDir, finalRoot, extractionRoot, pluginId }: { packagesDir: string; finalRoot: string; extractionRoot: string; pluginId: string },
): Promise<boolean> {
  if (!(await isRealDirectory({ ports, target: finalRoot }))) return false;
  if (await sameTree({ ports, left: finalRoot, right: extractionRoot })) return true;
  const aside = path.join(packagesDir, `.modified-${path.basename(finalRoot).slice(0, 12)}-${randomUUID()}`);
  await createUninstallModule(ports).stageForRemoval(packagesDir, finalRoot, { quarantined: aside });
  ports.onEvent?.({ event: 'agent-plugin-modified-revision-preserved', message: `Plugin '${pluginId}': an installed revision no longer matched its digest; it was kept at '${aside}' and the verified bytes were reinstalled.` });
  return false;
}

/** Same entry names, kinds and file bytes, recursively. @complexity O(f + b). */
async function sameTree({ ports, left, right }: {
  ports: AgentPluginLifecyclePorts;
  left: string;
  right: string;
}): Promise<boolean> {
  const [leftEntries, rightEntries] = await Promise.all([ports.filesystem.readdir(left, { withFileTypes: true }), ports.filesystem.readdir(right, { withFileTypes: true })]);
  if (leftEntries.length !== rightEntries.length) return false;
  const rightByName = new Map(rightEntries.map(entry => [entry.name, entry]));
  for (const entry of leftEntries) {
    const other = rightByName.get(entry.name);
    if (!other || entry.isDirectory() !== other.isDirectory() || entry.isFile() !== other.isFile()) return false;
    const [leftPath, rightPath] = [path.join(left, entry.name), path.join(right, entry.name)];
    if (!(await (entry.isDirectory() ? sameTree({ ports, left: leftPath, right: rightPath }) : sameFile({ ports, left: leftPath, right: rightPath })))) return false;
  }
  return true;
}

/** Size first, so a grown file is rejected without reading it. */
async function sameFile({ ports, left, right }: {
  ports: AgentPluginLifecyclePorts;
  left: string;
  right: string;
}): Promise<boolean> {
  if ((await ports.filesystem.stat(left)).size !== (await ports.filesystem.stat(right)).size) return false;
  return Buffer.from(await ports.filesystem.readFile(left)).equals(Buffer.from(await ports.filesystem.readFile(right)));
}

/** The `(target '...')` suffix on the symlink-rejection message, or nothing when the entry carries
 * no `linkTarget` at all — split out purely to keep that `&&`/ternary pair out of
 * {@link extractOneEntry}'s own branch count. */
export function symlinkRejectionMessage(entry: AgentPluginArchiveEntry): string {
  const targetSuffix = "linkTarget" in entry && entry.linkTarget ? ` (target '${entry.linkTarget}')` : "";
  return `archive entry '${entry.entryPath}' has kind '${entry.kind}', which Agent Plugin packages are not permitted to contain${targetSuffix}`;
}

/** `createPackagePathsModule(ports).normalizePackageEntryPath()`, with its thrown error re-shaped into the module's own
 * `AgentPluginInstallError` vocabulary. */
export function normalizeEntryPathOrThrow({ ports, entryPath }: {
  ports: AgentPluginLifecyclePorts;
  entryPath: string;
}): string {
  try {
    return createPackagePathsModule(ports).normalizePackageEntryPath(entryPath);
  } catch (error) {
    throw new AgentPluginInstallError({ code: "UNSAFE_ENTRY_PATH", message: `archive entry path is unsafe: '${entryPath}'` }, { cause: error });
  }
}

/** `createPackagePathsModule(ports).assertContainedOnDisk()`, with its thrown error re-shaped the same way. */
async function resolveContainedDestinationOrThrow({ ports, extractionRoot, normalized }: {
  ports: AgentPluginLifecyclePorts;
  extractionRoot: string;
  normalized: string;
}): Promise<string> {
  try {
    return await createPackagePathsModule(ports).assertContainedOnDisk(extractionRoot, normalized);
  } catch (error) {
    throw new AgentPluginInstallError({ code: "UNSAFE_ENTRY_PATH", message: `archive entry resolves outside the package root: '${normalized}'` }, {
      cause: error instanceof PackagePathViolation ? error : undefined,
    });
  }
}

/**
 * Applies every hardening rule in this module's header to one archive entry: symlink rejection,
 * path normalization, duplicate detection, containment, the per-file size cap, and (for a file
 * entry) the actual write. Returns the running total-extracted-bytes count, since that is the one
 * piece of `extractEntries`'s loop state a single entry's processing can change.
 */
// Refused BEFORE path normalization: a symlink entry is never acceptable regardless of how
// "safe" its own name looks, matching the ecosystem fix this module's header cites — validating
// where a permitted symlink might point is more attack surface than refusing the entry kind.
async function extractOneEntry(ports: AgentPluginLifecyclePorts, args: {
  entry: AgentPluginArchiveEntry;
  extractionRoot: string;
  seen: Set<string>;
  executablePaths: Set<string>;
  totalBytesSoFar: number;
}): Promise<number> {
  const { entry, extractionRoot, seen, executablePaths, totalBytesSoFar } = args;

  if (entry.kind !== "file" && entry.kind !== "directory") {
    throw new AgentPluginInstallError({ code: "SYMLINK_ENTRY_REJECTED", message: symlinkRejectionMessage(entry) });
  }

  const normalized = normalizeEntryPathOrThrow({ ports, entryPath: entry.entryPath });

  if (seen.has(normalized)) {
    throw new AgentPluginInstallError({ code: "DUPLICATE_ENTRY", message: `duplicate archive entry '${normalized}' — refusing a second write over an already-vetted first one` });
  }
  seen.add(normalized);

  const destination = await resolveContainedDestinationOrThrow({ ports, extractionRoot, normalized });

  if (entry.kind === "directory") {
    await ports.filesystem.mkdir(destination, { recursive: true, mode: 0o700 });
    return totalBytesSoFar;
  }

  if ((entry.declaredSize ?? 0) > LIMITS.maxFileBytes) {
    throw new AgentPluginInstallError({ code: "FILE_TOO_LARGE", message: `archive file '${normalized}' declares ${entry.declaredSize} bytes, over the ${LIMITS.maxFileBytes}-byte cap` });
  }

  await ports.filesystem.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  const totalBytes = await writeContainedFile(ports, {
    destination,
    normalized,
    stream: entry.openReadStream({}),
    totalBytesSoFar,
  });

  if (entry.executable) executablePaths.add(normalized);
  return totalBytes;
}

/**
 * Refuses a "million small files" archive from entry metadata alone, before a staging
 * transaction exists. Checking only inside the extraction loop meant an over-cap archive first
 * had the cap's worth of files contained, written and then deleted again. Every reader derives
 * its entries from the archive bytes, so a second iteration costs one central-directory walk
 * and opens no content stream.
 */
/** Ported from Jini 78d4b60b: reject from metadata before a staging transaction exists.
 * A second central-directory walk opens no content streams and avoids over-cap disk churn. */
export async function assertEntryCountWithinCap(entries: AsyncIterable<AgentPluginArchiveEntry>): Promise<void> {
  // Only the count matters, so the entries are stepped through without being bound to a name.
  // Leaving early closes the walk the way for-await would, without letting a failing close
  // replace the cap error.
  const iterator = entries[Symbol.asyncIterator]();
  let entryCount = 0;
  for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
    entryCount += 1;
    if (entryCount > LIMITS.maxEntries) {
      await Promise.resolve(iterator.return?.()).catch(() => undefined);
      throw tooManyEntriesError();
    }
  }
}

function tooManyEntriesError(): AgentPluginInstallError {
  return new AgentPluginInstallError({ code: "TOO_MANY_ENTRIES", message: `archive exceeds the ${LIMITS.maxEntries}-entry cap` });
}

/** Extracts every entry into `extractionRoot`, enforcing every hardening rule in this module's
 * header. Returns the set of archive-relative paths the archive marked executable, for
 * {@link freezeTree} to preserve the `+x` bit on. */
async function extractEntries({ ports, entries, extractionRoot }: {
  ports: AgentPluginLifecyclePorts;
  entries: AsyncIterable<AgentPluginArchiveEntry>;
  extractionRoot: string;
}): Promise<ReadonlySet<string>> {
  const seen = new Set<string>();
  const executablePaths = new Set<string>();
  let entryCount = 0;
  let totalBytes = 0;

  for await (const entry of entries) {
    entryCount += 1;
    // Still enforced here: the pre-pass trusts the reader to yield the same entries twice.
    if (entryCount > LIMITS.maxEntries) throw tooManyEntriesError();

    totalBytes = await extractOneEntry(ports, { entry, extractionRoot, seen, executablePaths, totalBytesSoFar: totalBytes });
  }

  const bytes = await translatePackage(ports, extractionRoot, seen);
  if (bytes) {
    if (entryCount >= LIMITS.maxEntries) throw tooManyEntriesError();
    const entry = { kind: "file" as const, entryPath: "plugin.json", declaredSize: bytes.length, executable: false, async *openReadStream() { yield bytes; } };
    await extractOneEntry(ports, { entry, extractionRoot, seen, executablePaths, totalBytesSoFar: totalBytes });
  }
  return executablePaths;
}

/** Streams one file entry to disk, bounding both its own size and the running archive total against
 * bytes ACTUALLY observed — never the archive format's declared size, which a decompression bomb
 * lies about by construction. `O_EXCL` refuses to write over anything already at `destination`
 * (there cannot legitimately be one — `extractEntries`'s duplicate check already refused a second
 * entry for the same path); `O_NOFOLLOW` refuses to follow a final-component symlink if the
 * filesystem somehow already had one (defense in depth — this module never creates one itself). */
async function writeContainedFile(ports: AgentPluginLifecyclePorts, params: {
  destination: string;
  normalized: string;
  stream: AsyncIterable<Uint8Array>;
  totalBytesSoFar: number;
}): Promise<number> {
  let flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
  if (ports.process.platform !== "win32") flags |= constants.O_NOFOLLOW;

  const handle = await ports.filesystem.open(params.destination, flags, 0o600);
  let fileBytes = 0;
  let totalBytes = params.totalBytesSoFar;

  try {
    for await (const chunk of params.stream) {
      fileBytes += chunk.byteLength;
      totalBytes += chunk.byteLength;

      if (fileBytes > LIMITS.maxFileBytes) {
        throw new AgentPluginInstallError({ code: "DECOMPRESSION_BOMB", message: `archive file '${params.normalized}' exceeded the ${LIMITS.maxFileBytes}-byte cap while decompressing — its declared size was a lie` });
      }
      if (totalBytes > LIMITS.maxTotalExtractedBytes) {
        throw new AgentPluginInstallError({ code: "TOTAL_SIZE_EXCEEDED", message: `archive exceeds the ${LIMITS.maxTotalExtractedBytes}-byte total extracted-size cap` });
      }

      await handle.write(chunk instanceof Buffer ? chunk : Buffer.from(chunk));
    }
  } finally {
    await handle.close();
  }

  return totalBytes;
}

/** Makes every file/directory under `root` read-only (executables keep `+x`, per the Agent Plugins
 * spec's own MCP `command` needing to launch a `./`-relative script — not exercised by anything in
 * this slice, since MCP execution is out of scope for v1, but the bit is preserved now rather than
 * silently dropped for whenever it is).
 *
 * Stated plainly rather than implied (`packages/mcp/src/federation/trust.ts`'s own "what this tier deliberately
 * does NOT claim" discipline): this is best-effort defense against an ACCIDENTAL same-process write
 * into what is supposed to be a read-only `PLUGIN_ROOT`, not a security boundary against a
 * determined attacker already running code as this same OS user — that user can `ports.filesystem.chmod` again. */
async function freezeTree({ ports, root, executables }: {
  ports: AgentPluginLifecyclePorts;
  root: string;
  executables: ReadonlySet<string>;
}, { prefix = "" }: { prefix?: string } = {}): Promise<void> {
  for (const entry of await ports.filesystem.readdir(root, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const absolute = path.join(root, entry.name);

    if (entry.isDirectory()) {
      await freezeTree({ ports, root: absolute, executables }, { prefix: relative });
      await ports.filesystem.chmod(absolute, 0o555);
    } else {
      await ports.filesystem.chmod(absolute, executables.has(relative) ? 0o555 : 0o444);
    }
  }
  await ports.filesystem.chmod(root, 0o555);
}

/** Publishes `extractionRoot` to `finalRoot` by ports.filesystem.rename — atomic on the same filesystem, so a reader
 * can never observe a partially-extracted package at the live path. Tolerates losing a race against
 * a concurrent install of the byte-identical digest (the same content, published a moment earlier by
 * another process) rather than treating that as a failure. */
// macOS reports EACCES, rather than ENOTEMPTY, when the winning install has already
// frozen its destination directory. Still require a real directory below: a permission
// failure with no published winner must remain PUBLISH_FAILED.
async function publish({ ports, extractionRoot, finalRoot }: {
  ports: AgentPluginLifecyclePorts;
  extractionRoot: string;
  finalRoot: string;
}): Promise<void> {
  try {
    await ports.filesystem.rename(extractionRoot, finalRoot);
  } catch (error) {

    if (!isErrnoException(error) || (error.code !== "EEXIST" && error.code !== "ENOTEMPTY" && error.code !== "EACCES")) {
      throw new AgentPluginInstallError({ code: "PUBLISH_FAILED", message: `failed to publish the extracted package to '${finalRoot}'` }, { cause: error });
    }
    if (!(await isRealDirectory({ ports, target: finalRoot }))) {
      throw new AgentPluginInstallError({ code: "PUBLISH_FAILED", message: `'${finalRoot}' exists but is not a real, published package directory` }, { cause: error });
    }
    // Lost the race to a concurrent install of identical bytes — the bytes at `finalRoot` are the
    // ones this install itself would have written, so this is not a failure.
  }
}

async function isRealDirectory({ ports, target }: {
  ports: AgentPluginLifecyclePorts;
  target: string;
}): Promise<boolean> {
  try {
    const info = await ports.filesystem.stat(target);
    return info.isDirectory();
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return false;
    throw error;
  }
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

function buildModule(ports: AgentPluginLifecyclePorts) {
  return {
    maxAgentPluginInstallArchiveBytes,
    withInstallBatch: <T>(workspaceRoot: string, run: (install: AgentPluginBatchInstall) => Promise<T>) => withInstallBatch({ ports, workspaceRoot, run }),
    installAgentPlugin: (required: InstallAgentPluginRequired, optional: InstallAgentPluginOptional = {}) => installAgentPlugin({ ports, required }, optional),
    indexInstalledRoot: (packageRoot: string, archiveDigest: string) => indexInstalledRoot({ ports, packageRoot, archiveDigest }),
  };
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one state/queue instance per injected host context. */
export function createInstallModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}
