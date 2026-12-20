import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import { createAgentPluginLayout } from '../../lifecycle/layout.js';
import { parseAgentPluginManifest } from '../../lifecycle/manifest.js';
import type { InstallUploadedAgentPluginOptional } from '../install-upload.js';

type Lifecycle = InstallUploadedAgentPluginOptional['lifecycle'];

/** Strict injected publication owner. It keeps the installed index the upload service reads. */
function publicationOwner({ candidate, initial }: { candidate: InstalledAgentPlugin; initial: readonly InstalledAgentPlugin[] }) {
  let installed = [...initial];
  let activations: Awaited<ReturnType<Lifecycle['setAgentPluginActivation']>> = { schemaVersion: 1,
    plugins: Object.fromEntries(initial.map(plugin => [plugin.pluginId, { enabled: false, origin: 'operator-installed' as const,
      updatedBy: 'previous-owner', updatedAt: '2026-11-28T00:00:00.000Z' }])) };
  const publish = vi.fn(async () => { installed = [candidate]; return candidate; });
  const lifecycle: Lifecycle = {
    installAgentPlugin: vi.fn<Lifecycle['installAgentPlugin']>(async (input, options = {}) => {
      if (input.expectedSha256 !== candidate.archiveDigest || input.workspaceId !== 'ws') throw new Error('wrong install scope');
      // Consume the same reader the real lifecycle receives, including wrapped-folder adapters.
      for await (const entry of input.archiveReader.entries({ archive: input.archive })) {
        if (entry.kind === 'file') for await (const _chunk of entry.openReadStream({})) { /* bounded fixture bytes */ }
      }
      if (options.previewOnly) return candidate;
      if (!options.publishGuard) throw new Error('upload omitted publication guard');
      return options.publishGuard({ plugin: candidate, publish }, {});
    }),
    listInstalledPlugins: vi.fn<Lifecycle['listInstalledPlugins']>(async () => installed),
    setAgentPluginActivation: vi.fn<Lifecycle['setAgentPluginActivation']>(async ({ pluginId, enabled, actor }, { origin = 'operator-installed' } = {}) => {
      activations = { schemaVersion: 1, plugins: { ...activations.plugins,
        [pluginId]: { enabled, origin, updatedBy: actor, updatedAt: '2026-11-29T00:00:00.000Z' } } };
      return activations;
    }),
    isAgentPluginRecordedAsBundled: vi.fn<Lifecycle['isAgentPluginRecordedAsBundled']>(async () => false),
    resolveAgentPluginActivation: vi.fn<Lifecycle['resolveAgentPluginActivation']>(async ({ pluginId }) => ({ verdict: activations.plugins[pluginId]?.enabled === false ? 'inactive' : 'active' })),
    stageForRemoval: vi.fn<Lifecycle['stageForRemoval']>(async ({ packageRoot }) => ({ original: packageRoot, quarantined: packageRoot + '.removed', originalMode: 0o555 })),
    restoreStagedTrees: vi.fn<Lifecycle['restoreStagedTrees']>(async ({ cause }) => cause),
    removeFrozenPackageTree: vi.fn<Lifecycle['removeFrozenPackageTree']>(async () => {}),
  };
  return { lifecycle, publish, installed: () => installed, activations: () => structuredClone(activations) };
}

/** Deterministic archive and host ports shared by upload and production tool-composition tests. */
export function uploadFixture({ initial = [], version = '2.0.0', files = ['plugin.json'] }: { files?: string[]; initial?: readonly InstalledAgentPlugin[]; version?: string | undefined } = {}) {
  const archive = Uint8Array.of(80, 75, 3, 4);
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const candidate: InstalledAgentPlugin = { pluginId: 'demo', id: 'publisher/demo', version: version || undefined, archiveDigest: sha256(archive),
    packageRoot: '/packages/demo/new', files, skills: [{ name: 'write', skillPath: 'skills/write/SKILL.md' }] };
  const owner = publicationOwner({ candidate, initial });
  const layout = { ...createAgentPluginLayout({ root: '/upload-tests' }), workspacesDir: '/upload-tests/ws' };
  const updateAgentPlugin = vi.fn<ReturnType<InstallUploadedAgentPluginOptional['createLifecycle']>['updateAgentPlugin']>(async () => ({
    plugin: candidate, alreadyInstalled: false, enabled: true, warnings: [],
  }));
  const createLifecycle = vi.fn<InstallUploadedAgentPluginOptional['createLifecycle']>(() => ({ updateAgentPlugin }));
  const options: InstallUploadedAgentPluginOptional = {
    layout, lifecycle: owner.lifecycle, createLifecycle, sha256, parseManifest: parseAgentPluginManifest,
    readInstallIdentity: async () => ({ id: 'publisher/demo', keywords: [], provides: [], warnings: [] }),
    archiveReader: { async *entries() {
      yield { kind: 'file', entryPath: 'plugin.json', async *openReadStream() {
        yield Buffer.from(JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'demo', ...(version ? { version } : {}) }));
      } };
    } },
    maxAgentPluginInstallArchiveBytes: () => 1024,
    contain: async () => '/contained', assertOwnedPluginPath: async () => '/contained',
    lstat: async () => { throw Object.assign(new Error('no partial publication'), { code: 'ENOENT' }); }, warnCleanup: vi.fn(),
  };
  return { ...owner, archive, candidate, layout, options, createLifecycle, updateAgentPlugin,
    input: { archive, expectedSha256: candidate.archiveDigest, workspaceId: 'ws', actor: 'owner' } };
}
