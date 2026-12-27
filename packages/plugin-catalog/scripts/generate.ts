/** Unpublished release tooling. Reads metadata and hashes files without importing plugin code. */
import { randomUUID } from 'node:crypto';
import { open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { readPluginIdentity, readPluginLocalization, type PluginIdentityExtension, type PluginLocalization } from '@jini-ai/core/plugin-directory';
import {
  AGENT_PLUGINS_PACKAGE, AGENT_PLUGINS_ROOT, agentPluginPackages, isPublishedAgentPluginFile, type AgentPluginPackageRow,
} from '../../../scripts/lib/agent-plugin-packages.js';
import type { CatalogEntry } from '../catalog.js';
export type { CatalogEntry } from '../catalog.js';
import { isProviderLibraryModule } from '../../../scripts/check-plugin-isolation.js';

interface BrowserProvider { kind: string; contractVersion: number; javascript: string }
interface PluginManifest {
  id?: string; name: string; version: string; description?: string; $schema?: string;
  extensions: Record<string, PluginIdentityExtension>;
  contributes?: { providers: { contract: string; contractVersion: number }[] };
  browserProviders?: BrowserProvider[];
  integrity?: Record<string, string>;
}
interface PackageManifest { name: string; version: string; description: string }
type CatalogKind = 'provider' | 'agent';
/** All provider runtimes ship from this distribution's independently addressable subpaths. */
const PROVIDER_DISTRIBUTION = '@jini-ai/provider-plugins';
/** Provider manifests retain their publisher namespace. Agent metadata resolves through
 * the portable parser so every host discovers the same bundled publisher identity. */
export const CATALOG_HOST_NAMESPACE = 'jini';
const I18N_SOURCES_FILENAME = 'i18n-sources.json';
interface CatalogPorts {
  readJson(file: string): Promise<unknown>;
  integrity(input: { sourceDir: string }): Promise<Record<string, string>>;
}

/** Project existing manifests into display metadata; no activation or loading authority.
 * @param required Local id (provider id or agent plugin name) and both manifests.
 * @param optional `kind` (default: by manifest format) and the shipping npm package (default: by plugin kind).
 * @returns One entry with an explicit pending-digests marker, preserving the agent version.
 * @throws TypeError for a package/id mismatch, malformed identity, or missing contract.
 * @example catalogEntry({ id: 'fixture-provider', packageManifest, pluginManifest })
 * @complexity O(k) in manifest keywords/identity fields, with no I/O. */
export function catalogEntry(required: {
  id: string; packageManifest: PackageManifest; pluginManifest: PluginManifest;
}, optional: { kind?: CatalogKind; packageName?: string } = {}): CatalogEntry {
  const { id, packageManifest: pkg, pluginManifest: plugin } = required;
  const kind = optional.kind ?? (plugin.$schema === undefined ? 'provider' : 'agent');
  const packageName = kind === 'agent' ? AGENT_PLUGINS_PACKAGE : PROVIDER_DISTRIBUTION;
  assertCatalogIdentity({ id, packageName, declaredPackageName: optional.packageName, pkg, plugin });
  return {
    ...(kind === 'agent' ? agentMetadata(required) : providerMetadata(required)), id,
    publisherIdentity: readPluginIdentity({ manifest: { ...plugin }, namespace: CATALOG_HOST_NAMESPACE, name: id }).id,
    packageName: pkg.name, version: pkg.version,
    description: plugin.description ?? plugin.name, expectedDigests: null,
    ...readPluginLocalization({ extension: plugin.extensions?.[CATALOG_HOST_NAMESPACE] }),
  };
}

function assertCatalogIdentity({ id, packageName, declaredPackageName, pkg, plugin }: {
  id: string; packageName: string; declaredPackageName: string | undefined; pkg: PackageManifest; plugin: PluginManifest;
}): void {
  // Both manifest layers must still identify the same package as the selected catalog source.
  if (pkg.name !== packageName || (declaredPackageName !== undefined && declaredPackageName !== packageName) || (plugin.id ?? plugin.name) !== id) {
    throw new TypeError(`Package and plugin identity disagree: ${id}`);
  }
}

type ArtifactMetadata = Pick<CatalogEntry, 'kind' | 'path' | 'pluginVersion' | 'contract'>;

/** Agent payloads sit at `<name>/` of the agent-plugins package (its subpath) and keep their own manifest version. */
function agentMetadata({ id, pluginManifest: plugin }: { id: string; pluginManifest: PluginManifest }): ArtifactMetadata {
  if (plugin.$schema === undefined) throw new TypeError(`Missing agent plugin schema: ${id}`);
  return { kind: 'agent', path: id, pluginVersion: plugin.version,
    contract: { id: 'agent-plugins', version: plugin.$schema.split('/').at(-2)! } };
}

/** Server providers name their contribution contract. A browser-only provider (no server
 * contribution) is described by its first browser declaration; no dummy server contribution is added. */
function providerMetadata({ id, packageManifest: pkg, pluginManifest: plugin }: {
  id: string; packageManifest: PackageManifest; pluginManifest: PluginManifest;
}): ArtifactMetadata {
  const provider = plugin.contributes?.providers[0];
  const browser = plugin.browserProviders?.[0];
  let contract: CatalogEntry['contract'];
  if (provider) contract = { id: provider.contract, version: provider.contractVersion };
  else if (browser && plugin.contributes === undefined) contract = { id: `browser-provider:${browser.kind}`, version: browser.contractVersion };
  else throw new TypeError(`Missing provider contract: ${id}`);
  return { kind: 'provider', path: `plugins/${id}/${pkg.version}`, pluginVersion: pkg.version, contract };
}

/** One catalog source. Kind comes from where the source lives, never from its id.
 * `packageDir` is the shipping package's folder under the packages root. */
interface CatalogSource { kind: CatalogKind; id: string; packageName: string; packageDir: string; sourceDir: string; manifestName: string }

/** Provider sources ship from provider-plugins; agent sources ship as agent-plugins subpaths. */
function catalogSources(required: {
  packagesRoot: string; providerIds: readonly string[]; agentPlugins: readonly AgentPluginPackageRow[];
}): CatalogSource[] {
  const providers = required.providerIds.map(id => ({ kind: 'provider' as const, id,
    packageName: PROVIDER_DISTRIBUTION, packageDir: 'provider-plugins',
    sourceDir: path.join(required.packagesRoot, 'provider-plugins/src', id), manifestName: 'jini.plugin.json' }));
  // Row source paths are repository-relative; the packages root sits directly under the repository root.
  const agents = required.agentPlugins.map(row => ({ kind: 'agent' as const, id: row.name, packageName: AGENT_PLUGINS_PACKAGE,
    packageDir: path.basename(AGENT_PLUGINS_ROOT), sourceDir: path.join(path.dirname(required.packagesRoot), row.sourceDir),
    manifestName: 'plugin.json' }));
  // Code-unit order, as the previous `ids.sort()`, so the generated catalog keeps its order.
  const order = (a: string, b: string) => (a < b ? -1 : Number(a > b));
  return [...providers, ...agents].sort((a, b) => order(a.id, b.id) || order(a.kind, b.kind));
}

/** Entries are keyed by (kind, id): a face and its provider may share a local id. Anything that would
 * still collapse two plugins into one record (same kind and id, or the same publisher identity across
 * kinds) is a hard error rather than a silent merge.
 * @throws TypeError naming the clashing key. */
function assertDistinctEntries(required: { entries: readonly CatalogEntry[] }): void {
  const keys = new Set<string>();
  const identities = new Set<string>();
  for (const entry of required.entries) {
    const key = `${entry.kind}:${entry.id}`;
    if (keys.has(key)) throw new TypeError(`Duplicate catalog entry: ${key}`);
    if (identities.has(entry.publisherIdentity)) throw new TypeError(`Catalog publisher identity clash: ${entry.publisherIdentity}`);
    keys.add(key);
    identities.add(entry.publisherIdentity);
  }
}

/** Generate a release catalog from reviewed packages and completed payloads via injected I/O.
 * No builder runs here: missing or stale payloads fail before a catalog is published.
 * @param required Packages root, provider source ids and agent layout rows (`agentPluginPackages`).
 * @param optional Reserved build-tool options.
 * @returns Entries in stable (id, kind) order with the integrity owner's exact file digests.
 * @throws On I/O failure, manifest drift, absent executable integrity, digest mismatch or an identity clash.
 * @example await generateCatalog({ packagesRoot, providerIds, agentPlugins: agentPluginPackages, ports })
 * @complexity O(n log n + b) for n packages and b payload bytes; no network or plugin imports. */
export async function generateCatalog(required: {
  packagesRoot: string; providerIds: readonly string[]; agentPlugins: readonly AgentPluginPackageRow[]; ports: CatalogPorts;
}, _optional: Record<string, never> = {}): Promise<CatalogEntry[]> {
  const { packagesRoot, ports } = required;
  const entries: CatalogEntry[] = [];
  for (const source of catalogSources(required)) {
    const root = path.join(packagesRoot, source.packageDir);
    const pkg = await ports.readJson(path.join(root, 'package.json')) as PackageManifest;
    const plugin = await ports.readJson(path.join(source.sourceDir, source.manifestName)) as PluginManifest;
    const entry = catalogEntry({ id: source.id, packageManifest: pkg, pluginManifest: plugin }, { kind: source.kind, packageName: source.packageName });
    const artifactRoot = path.join(root, entry.path);
    const artifact = await ports.readJson(path.join(artifactRoot, source.manifestName)) as PluginManifest;
    await sealEntry({ entry, plugin, artifact, artifactRoot, ports });
    const sources = await readCatalogI18nSources({ entry, artifactRoot, readJson: file => ports.readJson(file) });
    entries.push({ ...entry, ...sources });
  }
  assertDistinctEntries({ entries });
  return entries;
}

/** Translation-tool metadata is advisory; a malformed JSON sidecar leaves manifest defaults in place. */
export async function readCatalogI18nSources({ entry, artifactRoot, readJson }: {
  entry: CatalogEntry; artifactRoot: string; readJson: CatalogPorts['readJson'];
}): Promise<Pick<PluginLocalization, 'i18nSources'>> {
  // Read only a sidecar that the integrity owner found in the published agent payload.
  if (entry.kind !== 'agent' || !Object.hasOwn(entry.expectedDigests ?? {}, I18N_SOURCES_FILENAME)) return {};
  try {
    const i18nSources = await readJson(path.join(artifactRoot, I18N_SOURCES_FILENAME));
    return readPluginLocalization({ extension: undefined, i18nSources });
  } catch (error) {
    // A malformed optional JSON document need not prevent publication of valid base metadata.
    if (error instanceof SyntaxError) {
      // Parser messages may quote the sidecar contents.
      console.warn('CATALOG_I18N_INVALID_JSON: Translation metadata contains invalid JSON. Using manifest defaults.');
      return {};
    }
    throw error;
  }
}

/** Executable files a provider payload must carry: the server entry when it contributes server
 * providers, and each declared browser bundle. */
function providerEntryFiles(required: { plugin: PluginManifest }): string[] {
  const files = (required.plugin.browserProviders ?? []).map(browser => browser.javascript);
  return required.plugin.contributes ? ['server/index.mjs', ...files] : files;
}

/** An agent payload is its source folder, read in place: drop files the tarball never carries (tests). */
function publishedDigests(required: { kind: CatalogKind; id: string; digests: Record<string, string> }): Record<string, string> {
  if (required.kind === 'provider') return required.digests;
  return Object.fromEntries(Object.entries(required.digests).filter(([file]) => isPublishedAgentPluginFile({ path: file, pluginId: required.id })));
}

/** Bind display metadata to completed payload files; reject stale manifests before publishing.
 * Agent digests describe files, not the host-specific installer archive encoding.
 * @throws TypeError on metadata/integrity drift or an empty payload. O(b + f) for bytes/files. */
async function sealEntry(required: {
  entry: CatalogEntry; plugin: PluginManifest; artifact: PluginManifest; artifactRoot: string; ports: CatalogPorts;
}): Promise<void> {
  const { entry, plugin, artifact, artifactRoot, ports } = required;
  const expected = { ...plugin, version: entry.pluginVersion,
    ...(entry.kind === 'provider' ? { integrity: artifact.integrity } : {}) };
  if (!isDeepStrictEqual(artifact, expected)) throw new TypeError(`Stale plugin metadata: ${entry.id}`);
  const digests = publishedDigests({ kind: entry.kind, id: entry.id, digests: await ports.integrity({ sourceDir: artifactRoot }) });
  entry.expectedDigests = digests;
  if (entry.kind === 'provider' && !isDeepStrictEqual(artifact.integrity, digests)) {
    throw new TypeError(`Plugin integrity mismatch: ${entry.id}`);
  }
  const entryFiles = entry.kind === 'provider' ? providerEntryFiles({ plugin }) : [];
  if (entryFiles.some(file => !digests[file])) throw new TypeError(`Missing provider entry digest: ${entry.id}`);
  if (Object.keys(digests).length === 0) throw new TypeError(`Missing plugin digests: ${entry.id}`);
}

/** Release-only composition reuses the installer's integrity owner, never a vendor entry point.
 * Writes atomically only after every entry succeeds; propagates filesystem/integrity failures. */
async function writeCatalog(): Promise<void> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const packagesRoot = path.dirname(root);
  const names = await readdir(path.join(packagesRoot, 'provider-plugins/src'), { withFileTypes: true });
  const ids = names.filter(item => item.isDirectory() && !item.name.startsWith('__') && !isProviderLibraryModule({ name: item.name }))
    .map(item => item.name);
  const { computePluginIntegrity } = await import('@jini-ai/plugins/host/node');
  const entries = await generateCatalog({ packagesRoot, providerIds: ids, agentPlugins: agentPluginPackages, ports: {
    readJson: async file => JSON.parse(await readFile(file, 'utf8')) as unknown,
    integrity: computePluginIntegrity,
  } });
  const contents = JSON.stringify(entries, null, 2) + '\n';
  const temporary = path.join(root, `.catalog-${randomUUID()}.json`);
  // Only clean up a file this invocation successfully created.
  const file = await open(temporary, 'wx');
  try {
    await file.writeFile(contents);
    await file.close();
    await rename(temporary, path.join(root, 'catalog.json'));
  } catch (error) {
    await file.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  writeCatalog().catch(error => { console.error(error); process.exitCode = 1; });
}
