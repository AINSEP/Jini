/** EXTRACT-S6 L1c part 2: the plugin runtime core wired by a SECOND host through the public
 * `./host/node` entry only, with its own wording, source policy, Tier-2 runner, SDK hook id,
 * telemetry projection, lookup/admission and importer. Proves each required input is the one the
 * runtime uses (none is defaulted inside Jini) and the moved error class keeps its identity. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import {
  createPluginInvocationBinding,
  createPluginRuntimeCore,
  PluginUninstallPathError,
  type PluginRuntimeHostBinding,
  type PluginRuntimeLookup,
  type PluginRuntimeSource,
  type PluginRuntimeText,
} from '../../node/index.js';
import type { PluginManifest } from '../../manifest.js';
import type { PluginSourcePolicyPort } from '../../source-policy.js';
import type { PluginSdkBinding } from '../../ports.js';
import { withFileLock } from '@jini-ai/platform/fs/file-lock';
import { InMemoryPluginActivationRepo } from '../../repo.memory.js';
import { manifestHost, pluginSdkBinding as baseBinding } from '../support/fixture-bindings.js';

const HOOK = 'record.preCommit';
const sdkBinding: PluginSdkBinding = {
  ...baseBinding, hookIds: [HOOK], beforeSaveHook: HOOK, hookSemantics: { [HOOK]: 'shared' },
};
const hostBinding: PluginRuntimeHostBinding = {
  capabilityVocabulary: ['content.read', 'content.extend', 'hooks.attach'],
  declarativeContentTypes: manifestHost.declarativeContentTypes,
  coreOwnerName: 'Acme core',
  identityNamespace: 'acme',
  localInstallDisabledMessage: 'Acme: local install is off.',
  tierPolicy: { execution: 'in-process', allowLoad: () => true, siteErrors: () => [], checkInstall: () => {} },
  archiveReader: async () => { throw new Error('archive reads are outside this test'); },
  verifyDigest: async () => 'sha256-acme',
  createInvocationCoreDeps: ({ pluginId, declaredHooks }) =>
    createPluginInvocationBinding({ pluginId, declaredHooks, beforeSaveHook: HOOK }, {}),
  fileLock: { withFileLock },
};
const text: PluginRuntimeText = {
  scaffoldEntry: '// acme scaffold\nexport default {};\n',
  reloadApprovalRequired: ({ added }) => `ACME_APPROVAL ${added.join('+')}`,
  restoreFailedReason: 'acme restore failed',
};
const manifest: PluginManifest = {
  id: 'acme-stamp', name: 'Acme Stamp', version: '1.0.0', sdkRange: '>=0.0.0', engine: 1, tier: 'tier-3',
  capabilities: ['content.read', 'hooks.attach'], hooks: [HOOK], fields: [], integrity: {},
};

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

function secondHost(setup: (sdk: Record<string, unknown>) => void) {
  const repo = new InMemoryPluginActivationRepo({ initialRows: [
    { pluginId: 'acme-stamp', workspaceId: 'acme-ws' as never, version: '1.0.0', enabled: true, updatedAt: '2026-11-09T00:00:00.000Z' },
  ] });
  const importModule = vi.fn(async () => ({ default: { definition: { setup } } }));
  const sources: PluginRuntimeSource[] = [{ source: 'built-in', manifest, entryPath: 'acme:stamp', importModule }];
  const createModuleImporter = vi.fn((required: { manifest: PluginManifest; source: 'built-in' | 'site' }, optional: { importModule?: (entryPath: string) => Promise<unknown> } = {}) =>
    async ({ modulePath }: { modulePath: string }) => {
      expect(required.manifest.id).toBe('acme-stamp');
      const moduleValue = await optional.importModule!(modulePath) as { default: unknown };
      return { exported: moduleValue.default };
    });
  const tier2CallRunner = vi.fn(async () => { throw new Error('no tier-2 plugin here'); });
  const policy: PluginSourcePolicyPort = { localInstallEnabled: () => false, confirmEnable: () => false };
  const capture = vi.fn();
  const getPlugin = vi.fn(async () => null);
  const lookup: PluginRuntimeLookup = {
    getPlugin, findProviders: async () => [],
    withInstallIdentity: ({ run }) => run(),
  };
  const required = {
    workspaceId: 'acme-ws', clock: { nowMs: () => Date.parse('2026-11-09T00:00:00Z') } as never, activationRepo: repo, sources,
    pluginSourcePolicy: policy, tier2CallRunner: tier2CallRunner as never, pluginSdkBinding: sdkBinding, hostBinding,
    createModuleImporter: createModuleImporter as never, text,
    quarantineTelemetry: ({ pluginId }: { pluginId: string }) => ({ event: { kind: 'acme.quarantine', pluginId }, options: { channel: 'ops' } }),
  };
  return { repo, importModule, createModuleImporter, tier2CallRunner, policy, capture, getPlugin, lookup, required };
}

async function unpublishedInstallHost({ onAdmission, enableInstalledPlugins = true }: { onAdmission: PluginRuntimeLookup['withInstallIdentity']; enableInstalledPlugins?: boolean }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'acme-unpublished-'));
  dirs.push(root);
  const sourceDir = path.join(root, 'source');
  await mkdir(sourceDir);
  await writeFile(path.join(sourceDir, 'jini.plugin.json'), JSON.stringify({
    id: 'declarative', name: 'Unpublished fixture', version: '1.0.0', sdkRange: '^0.1.0',
    engine: 1, tier: 'tier-1', capabilities: [], hooks: [], fields: [], integrity: {},
  }));
  const host = secondHost(() => {});
  const runtime = createPluginRuntimeCore(host.required, {
    installDir: path.join(root, 'plugins'),
    enableInstalledPlugins,
    lookup: () => ({ ...host.lookup, withInstallIdentity: onAdmission }),
  });
  return { runtime, sourceDir, required: host.required };
}

describe('createPluginRuntimeCore (second host via @jini-ai/plugins/host/node)', () => {
  it.each([true, false])('publishes under its admission identity with default activation %s', async (enabled) => {
    const candidates: unknown[] = [];
    const { runtime, sourceDir, required } = await unpublishedInstallHost({ enableInstalledPlugins: enabled, onAdmission: async ({ candidate, run }) => {
      candidates.push(candidate);
      return run();
    } });
    try {
      const installer = runtime.pluginInstaller!;
      const preview = await installer.preview({ sourceDir });
      expect(await installer.install({ sourceDir, expectedDigest: preview.digest })).toEqual({ ...preview, enabled });
      const activation = await required.activationRepo.getActivation({ workspaceId: required.workspaceId, pluginId: 'declarative' });
      expect(activation).toEqual(enabled ? expect.objectContaining({ enabled: true, version: '1.0.0' }) : null);
      expect(candidates).toEqual([{ id: 'unknown/declarative', localId: 'declarative', family: 'site-runtime' }]);
      expect((await runtime.discoverPlugins()).find(record => record.id === 'declarative')).toMatchObject({
        id: 'declarative', version: '1.0.0', source: 'site', status: 'valid', errors: [],
      });
      expect(JSON.parse(await readFile(path.join(sourceDir, '..', 'plugins', 'declarative', '1.0.0', 'jini.plugin.json'), 'utf8'))).toMatchObject({
        id: 'declarative', version: '1.0.0', integrity: {},
      });
    } finally { await runtime.dispose({}, {}); }
  });

  it('preserves the caller consent digest when the runtime takes a fresh install preview', async () => {
    const candidates: unknown[] = [];
    const { runtime, sourceDir, required } = await unpublishedInstallHost({ enableInstalledPlugins: enabled, onAdmission: async ({ candidate, run }) => {
      candidates.push(candidate);
      return run();
    } });
    try {
      await expect(runtime.pluginInstaller!.install({ sourceDir, expectedDigest: 'sha256-stale-consent' })).rejects.toMatchObject({
        name: 'PluginInstallError', code: 'PLUGIN_CHANGED_SINCE_PREVIEW', message: 'Package changed since preview. Review it again.',
      });
      expect(candidates).toEqual([{ id: 'unknown/declarative', localId: 'declarative', family: 'site-runtime' }]);
      expect((await runtime.discoverPlugins()).filter(record => record.id === 'declarative')).toEqual([]);
    } finally { await runtime.dispose({}, {}); }
  });

  it('loads through the host importer, SDK hook id and lookup, and projects quarantine telemetry', async () => {
    let sdkSeen: Record<string, unknown> | undefined;
    const host = secondHost((sdk) => {
      sdkSeen = sdk;
      (sdk.addFilter as (hook: string, filter: () => never) => void)(HOOK, () => { throw new Error('acme filter failed'); });
    });
    const runtime = createPluginRuntimeCore(host.required, { tracker: () => ({ capture: host.capture }), lookup: () => host.lookup, failureThreshold: 1 });
    expect(runtime.pluginSourcePolicy).toBe(host.policy);

    await runtime.onPluginEnabled('acme-stamp');
    expect(host.createModuleImporter).toHaveBeenCalledWith(
      { manifest, source: 'built-in' }, expect.objectContaining({ importModule: host.importModule }),
    );
    expect(host.importModule).toHaveBeenCalledWith('acme:stamp');
    expect(host.tier2CallRunner).not.toHaveBeenCalled();
    expect(runtime.pluginLoadedVersion({ id: 'acme-stamp' })).toBe('1.0.0');
    // The host lookup reaches the plugin SDK through the core facade.
    await (sdkSeen!.plugins as { getPlugin: (q: { id: string }) => Promise<unknown> }).getPlugin({ id: 'other' });
    expect(host.getPlugin).toHaveBeenCalledTimes(1);

    const entry = { workspaceId: 'acme-ws', sku: 'A-1', ext: {} };
    // Preview writes and counts nothing; the save path then quarantines at threshold 1.
    await runtime.previewPluginBeforeSave('acme-stamp', entry as never).catch(() => undefined);
    expect(host.capture).not.toHaveBeenCalled();
    await runtime.beforeSaveHook(entry as never).catch(() => undefined);
    await vi.waitFor(() => expect(host.capture).toHaveBeenCalledTimes(1));
    expect(host.capture).toHaveBeenCalledWith({ kind: 'acme.quarantine', pluginId: 'acme-stamp' }, { channel: 'ops' });
    const row = (await host.repo.listAll()).find((candidate) => candidate.pluginId === 'acme-stamp');
    expect(row).toMatchObject({ workspaceId: 'acme-ws', enabled: false, quarantineFailureCount: 1 });
    expect(runtime.pluginLoadedVersion({ id: 'acme-stamp' })).toBeUndefined();
    await runtime.dispose({}, {});
  });

  it('sends a tier-2 built-in to the worker with its declared sourceDir as the registered package root', async () => {
    // The entry sits directly inside sourceDir, so the loader's two-levels-up guess would register
    // the PARENT folder that holds every built-in, and the worker's import policy would treat all
    // of them as one package.
    const host = secondHost(() => {});
    const seen: unknown[] = [];
    const runCall = vi.fn(async (request: unknown) => { seen.push(request); return { ok: false, stage: 'import', error: 'stop here' }; });
    const tier2: PluginManifest = { ...manifest, tier: 'tier-2' };
    const sources = (sourceDir?: string): PluginRuntimeSource[] => [{
      source: 'built-in', manifest: tier2, entryPath: '/app/built-ins/acme-stamp/plugin.mjs', importModule: host.importModule,
      ...(sourceDir === undefined ? {} : { sourceDir }),
    }];
    for (const [sourceDir, expected] of [['/app/built-ins/acme-stamp', '/app/built-ins/acme-stamp'], [undefined, '/app/built-ins']] as const) {
      seen.length = 0;
      const runtime = createPluginRuntimeCore({ ...host.required, sources: sources(sourceDir), tier2CallRunner: runCall as never,
        hostBinding: { ...hostBinding, tierPolicy: { ...hostBinding.tierPolicy, execution: 'worker' } } });
      await runtime.onPluginEnabled('acme-stamp').catch(() => undefined);
      expect(seen).toHaveLength(1);
      expect((seen[0] as { plugin: { packageRoot?: string } }).plugin.packageRoot).toBe(expected);
      await runtime.dispose({}, {});
    }
  });

  it('uses the host scaffold text and install layout, and keeps the uninstall-path error identity', async () => {
    const installDir = await mkdtemp(path.join(os.tmpdir(), 'acme-plugins-'));
    dirs.push(installDir, `${installDir}-runtime`);
    const host = secondHost(() => {});
    const runtime = createPluginRuntimeCore(host.required, { installDir });
    expect(runtime.pluginInstaller).toBeDefined();
    await runtime.pluginSource!.create({ id: 'acme-draft', name: 'Acme Draft', description: 'second host' }, {});
    const { content } = await runtime.pluginSource!.read({ id: 'acme-draft', path: 'server/index.mjs' }, {});
    expect(content).toBe(text.scaffoldEntry);

    const located = await runtime.locatePluginPackageDirs('acme-draft');
    expect(located.liveParent).toBe(path.resolve(installDir));
    expect(located.parkedDir).toBe(path.resolve(`${path.resolve(installDir)}-trash`, 'acme-draft'));
    const refused = await runtime.locatePluginPackageDirs('../escape').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PluginUninstallPathError);
    expect((refused as Error).name).toBe('PluginUninstallPathError');
    await runtime.dispose({}, {});
  });

  it('installs a sealed package inside the host lookup install-identity guard under its publisher id, and installs nothing when the guard refuses', async () => {
    // A draft without publisher metadata is guarded as `unknown/<id>`; one naming a publisher in the host namespace uses that id.
    for (const { publisher, refuse, expectedId } of [
      { publisher: 'vendor/acme-draft', refuse: false, expectedId: 'vendor/acme-draft' },
      { publisher: undefined, refuse: true, expectedId: 'unknown/acme-draft' },
    ]) {
      const installDir = await mkdtemp(path.join(os.tmpdir(), 'acme-identity-'));
      dirs.push(installDir, `${installDir}-runtime`, `${installDir}-trash`);
      const host = secondHost(() => {});
      const candidates: unknown[] = [];
      const lookup: PluginRuntimeLookup = { ...host.lookup, withInstallIdentity: async ({ candidate, run }) => {
        candidates.push(candidate);
        if (refuse) throw new Error('identity held elsewhere');
        return run();
      } };
      const runtime = createPluginRuntimeCore({ ...host.required, pluginSourcePolicy: { ...host.policy, localInstallEnabled: () => true } }, { installDir, lookup: () => lookup });
      const source = runtime.pluginSource!;
      await source.create({ id: 'acme-draft', name: 'Acme Draft', description: 'identity guard' }, {});
      if (publisher !== undefined) {
        const draft = JSON.parse((await source.read({ id: 'acme-draft', path: 'jini.plugin.json' }, {})).content) as Record<string, unknown>;
        await source.write({ id: 'acme-draft', path: 'jini.plugin.json', content: JSON.stringify({ ...draft, extensions: { acme: { id: publisher } } }) }, {});
      }
      const sealed = source.seal({ id: 'acme-draft' }, {});
      if (refuse) await expect(sealed).rejects.toThrow('identity held elsewhere');
      else expect(await sealed).toMatchObject({ installed: true, plugin: { id: 'acme-draft', version: '0.1.0', publisherId: publisher } });
      expect(candidates).toEqual([{ id: expectedId, localId: 'acme-draft', family: 'site-runtime' }]);
      expect((await runtime.discoverPlugins()).some((record) => record.id === 'acme-draft')).toBe(!refuse);
      await runtime.dispose({}, {});
    }
  });

  it('logs a boot re-attach failure with fixed words and its reference', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const host = secondHost(() => {});
      const failure = new Error('boom api_key=SECRETSECRETSECRETSECRET');
      // The host importer factory runs inside the attachment, so its throw reaches the boot re-attach catch.
      const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
      const runtime = createPluginRuntimeCore({ ...host.required, createModuleImporter: (() => { throw failure; }) as never }, { reporter });
      await runtime.attachEnabledPluginsAtBoot();
      expect(warn).toHaveBeenCalledWith("[plugin-runtime] boot re-attach failed for 'acme-stamp' (error ERR-1111-1111-1111-0001)");
      expect(reports).toHaveLength(1);
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/boom|SECRETSECRET|runtime-core\.extract-s6/);
      await runtime.dispose({}, {});
    } finally { warn.mockRestore(); }
  });
});
