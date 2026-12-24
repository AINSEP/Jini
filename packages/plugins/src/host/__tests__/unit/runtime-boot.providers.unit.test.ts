/** Provider-plugin admission through the runtime core: which plugins load ahead of application work,
 * the bounded wait, failure isolation, and the boot re-attach skip for providers. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withFileLock } from '@jini-ai/platform/fs/file-lock';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { createPluginInvocationBinding, createPluginRuntimeCore, type PluginRuntimeCoreOptional, type PluginRuntimeSource } from '../../node/index.js';
import type { PluginManifest } from '../../manifest.js';
import { PluginConflictError } from '../../plugin-claims.js';
import { InMemoryPluginActivationRepo } from '../../repo.memory.js';
import { manifestHost, pluginSdkBinding } from '../support/fixture-bindings.js';

const HOOK = 'record.preCommit';
const WS = 'prov-ws';
const providerDecl = { contract: 'fixture', id: 'fixture', contractVersion: 1 as const };
const manifestFor = (id: string, provides: boolean): PluginManifest => ({
  id, name: id, version: '1.0.0', sdkRange: '>=0.0.0', engine: 1, tier: 'tier-3',
  capabilities: provides ? ['providers.register'] : ['content.read'], hooks: [], fields: [], integrity: {},
  ...(provides ? { contributes: { providers: [providerDecl] } } : {}),
});
type Setup = (sdk: PluginSdk) => void | Promise<void>;
const registerProvider = (sdk: PluginSdk) => sdk.providers.register({ ...providerDecl, factory: () => ({ port: 'ok', dispose() {} }) });
/** A setup that registers its provider only once the test releases it. */
function gatedSetup() {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const running = new Promise<void>((resolve) => { started = resolve; });
  const setup = vi.fn(async (sdk: PluginSdk) => { started(); await gate; registerProvider(sdk); });
  return { setup, running, release };
}

function host(plugins: Array<{ id: string; provides: boolean; enabled: boolean | null; setup?: Setup }>, options: { failListAllCall?: number; nowMs?: () => number; runtime?: PluginRuntimeCoreOptional } = {}) {
  const importModule = vi.fn(async (entryPath: string) => {
    const plugin = plugins.find((candidate) => `entry:${candidate.id}` === entryPath)!;
    return { default: { definition: { setup: plugin.setup ?? (() => {}) } } };
  });
  const sources: PluginRuntimeSource[] = plugins.map(({ id, provides }) => ({ source: 'built-in', manifest: manifestFor(id, provides), entryPath: `entry:${id}`, importModule }));
  const repo = new InMemoryPluginActivationRepo({ initialRows: plugins.flatMap(({ id, enabled }) => enabled === null ? [] : [{ pluginId: id, workspaceId: WS as never, version: '1.0.0', enabled, updatedAt: '2026-11-27T00:00:00.000Z' }]) });
  let listAllCalls = 0;
  const listAll = repo.listAll.bind(repo);
  repo.listAll = async (...args: Parameters<typeof repo.listAll>) => {
    listAllCalls += 1;
    if (listAllCalls === options.failListAllCall) throw new Error('activation store offline');
    return listAll(...args);
  };
  const runtime = createPluginRuntimeCore({
    workspaceId: WS, clock: { nowMs: options.nowMs ?? (() => 0) } as never, activationRepo: repo, sources,
    pluginSourcePolicy: { localInstallEnabled: () => false, confirmEnable: () => false },
    tier2CallRunner: (async () => { throw new Error('no tier-2 here'); }) as never,
    pluginSdkBinding: { ...pluginSdkBinding, hookIds: [HOOK], beforeSaveHook: HOOK, hookSemantics: { [HOOK]: 'shared' } },
    hostBinding: {
      capabilityVocabulary: ['content.read', 'providers.register'], declarativeContentTypes: manifestHost.declarativeContentTypes,
      coreOwnerName: 'Prov core', identityNamespace: 'prov', localInstallDisabledMessage: 'off',
      tierPolicy: { execution: 'in-process', allowLoad: () => true, siteErrors: () => [], checkInstall: () => {} },
      archiveReader: async () => { throw new Error('no archives'); }, verifyDigest: async () => 'sha256-x',
      createInvocationCoreDeps: ({ pluginId, declaredHooks }) => createPluginInvocationBinding({ pluginId, declaredHooks, beforeSaveHook: HOOK }, {}),
      fileLock: { withFileLock },
    },
    createModuleImporter: ((_required: unknown, optional: { importModule: (entryPath: string) => Promise<{ default: unknown }> }) =>
      async ({ modulePath }: { modulePath: string }) => ({ exported: (await optional.importModule(modulePath)).default })) as never,
    text: { scaffoldEntry: 'export default {};\n', reloadApprovalRequired: () => 'approve', restoreFailedReason: 'restore failed' },
    quarantineTelemetry: ({ pluginId }: { pluginId: string }) => ({ event: { kind: 'q', pluginId }, options: {} }),
  }, options.runtime ?? {});
  return { runtime, importModule, repo };
}

let warn: ReturnType<typeof vi.spyOn>;
afterEach(() => { warn?.mockRestore(); });
/** A recording reporter handing out real incident ids, ERR-1111-1111-1111-0001 upward. */
const recording = () => createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001', 'ERR-1111-1111-1111-0002', 'ERR-1111-1111-1111-0003', 'ERR-1111-1111-1111-0004'], iso: '2026-01-01T00:00:00.000Z' });
const quietWarn = () => { warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined); return warn; };

it('refreshes a changed same-version bundle once and preserves plugin settings and data', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bundled-boot-'));
  const id = 'charts-fixture';
  const version = '1.0.0';
  const installDir = path.join(root, 'addons', 'plugins');
  const slot = path.join(installDir, id);
  const live = path.join(slot, version);
  const sourceDir = path.join(root, 'bundle');
  const logger = { warn: vi.fn() };
  const runtimeOptions = { installDir, bundledSitePlugins: [{ id, version, sourceDir }], logger };
  const { runtime, repo } = host([{ id, provides: false, enabled: false }], { runtime: runtimeOptions });
  try {
    const manifest = JSON.stringify(manifestFor(id, false));
    await mkdir(sourceDir);
    await mkdir(live, { recursive: true });
    await Promise.all([
      writeFile(path.join(sourceDir, 'jini.plugin.json'), manifest),
      writeFile(path.join(live, 'jini.plugin.json'), manifest),
      writeFile(path.join(sourceDir, 'provider.js'), 'new'),
      writeFile(path.join(live, 'provider.js'), 'old'),
      writeFile(path.join(slot, '.settings.json'), '{"theme":"dark"}'),
    ]);
    const activations = await repo.listAll();
    await runtime.listProviderPlugins({});
    expect(await readFile(path.join(live, 'provider.js'), 'utf8')).toBe('new');
    expect(await readFile(path.join(slot, '.settings.json'), 'utf8')).toBe('{"theme":"dark"}');
    expect(await readFile(path.join(slot, '.1.0.0.bundled-digest'), 'utf8')).toMatch(/^sha256-[0-9a-f]{64}\n$/);
    expect(await repo.listAll()).toEqual(activations);
    expect(await readdir(installDir + '-staging')).toEqual([]);
    const installed = await stat(live);
    const { runtime: restarted } = host([{ id, provides: false, enabled: false }], { runtime: runtimeOptions });
    try { await restarted.attachEnabledPluginsAtBoot(); }
    finally { await restarted.dispose({}); }
    expect((await stat(live)).ino).toBe(installed.ino);
    expect(logger.warn.mock.calls).toEqual([[{ message: 'PLUGIN_RESYNCED:charts-fixture@1.0.0' }]]);
  } finally {
    await runtime.dispose({});
    await rm(root, { recursive: true, force: true });
  }
});

describe('provider plugin admission', () => {
  it('loads nothing and reads nothing for an empty request', async () => {
    const { runtime, importModule } = host([{ id: 'prov-a', provides: true, enabled: true }]);
    expect(await runtime.loadProviderPlugins({ pluginIds: [] }, {})).toEqual([]);
    expect(importModule).not.toHaveBeenCalled();
    await runtime.dispose({}, {});
  });

  it('loads only requested, enabled, provider-declaring plugins and lists the enabled providers', async () => {
    const { runtime, importModule } = host([
      { id: 'prov-a', provides: true, enabled: true },
      { id: 'prov-off', provides: true, enabled: false },
      { id: 'plain', provides: false, enabled: true },
      { id: 'prov-unasked', provides: true, enabled: true },
    ]);
    expect(await runtime.listProviderPlugins({}, {})).toEqual([
      { pluginId: 'prov-a', providers: [providerDecl] },
      { pluginId: 'prov-unasked', providers: [providerDecl] },
    ]);
    expect(await runtime.loadProviderPlugins({ pluginIds: ['prov-a', 'prov-off', 'plain'] }, {})).toEqual(['prov-a']);
    expect(importModule.mock.calls).toEqual([['entry:prov-a']]);
    expect(runtime.pluginLoadedVersion({ id: 'prov-a' })).toBe('1.0.0');
    await runtime.dispose({}, {});
  });

  it('isolates a provider whose setup throws: not loaded, revoked, warned with its id', async () => {
    const spy = quietWarn();
    const { reporter, reports } = recording();
    const { runtime } = host([
      { id: 'prov-bad', provides: true, enabled: true, setup: () => { throw new Error('setup exploded'); } },
      { id: 'prov-good', provides: true, enabled: true },
    ], { runtime: { reporter } });
    expect(await runtime.loadProviderPlugins({ pluginIds: ['prov-bad', 'prov-good'] }, {})).toEqual(['prov-good']);
    expect(runtime.pluginLoadedVersion({ id: 'prov-bad' })).toBeUndefined();
    expect(spy.mock.calls).toContainEqual(["[plugin-runtime] provider plugin 'prov-bad' failed to load. Its provider remains unavailable. (error ERR-1111-1111-1111-0001)"]);
    expect(reports).toHaveLength(1);
    await runtime.dispose({}, {});
  });

  it('stops waiting on a stalled provider at the deadline and revokes it so a late setup cannot publish', async () => {
    const spy = quietWarn();
    const { setup, release } = gatedSetup();
    const { reporter, reports } = recording();
    const { runtime } = host([{ id: 'prov-slow', provides: true, enabled: true, setup }], { runtime: { reporter } });
    expect(await runtime.loadProviderPlugins({ pluginIds: ['prov-slow'] }, { timeoutMs: 20 })).toEqual([]);
    // Resolving while setup is still pending proves the deadline won; the log names the class only.
    expect(spy.mock.calls).toContainEqual(["[plugin-runtime] provider plugin 'prov-slow' failed to load. Its provider remains unavailable. (error ERR-1111-1111-1111-0001)"]);
    expect(reports).toHaveLength(1);
    release();
    await runtime.dispose({}, {});
    expect(runtime.pluginLoadedVersion({ id: 'prov-slow' })).toBeUndefined();
    expect(runtime.providerContributions.list({})).toEqual([]);
  });

  it('publishes no provider for a plugin disabled while its setup is running', async () => {
    const { setup, running, release } = gatedSetup();
    const { runtime } = host([{ id: 'prov-a', provides: true, enabled: true, setup }]);
    const enabling = runtime.onPluginEnabled('prov-a').catch((error: unknown) => error);
    await running;
    runtime.onPluginDisabled('prov-a');
    release();
    expect(await enabling).toMatchObject({ pluginId: 'prov-a' });
    expect(runtime.providerContributions.list({})).toEqual([]);
    expect(runtime.pluginLoadedVersion({ id: 'prov-a' })).toBeUndefined();
    await runtime.dispose({}, {});
  });

  it('shares one load between boot and an overlapping provider request', async () => {
    const spy = quietWarn();
    const { setup, running, release } = gatedSetup();
    const { runtime } = host([{ id: 'prov-a', provides: true, enabled: true, setup }]);
    const boot = runtime.attachEnabledPluginsAtBoot();
    await running;
    const requested = runtime.loadProviderPlugins({ pluginIds: ['prov-a'] }, {});
    // Let the request reach the in-flight load; its steps before that are all in memory.
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    expect(await requested).toEqual(['prov-a']);
    await boot;
    expect(setup).toHaveBeenCalledOnce();
    expect(runtime.pluginLoadedVersion({ id: 'prov-a' })).toBe('1.0.0');
    expect(runtime.providerContributions.list({}).map((row) => row.pluginId)).toEqual(['prov-a']);
    expect(spy.mock.calls).toEqual([]);
    await runtime.dispose({}, {});
  });

  it('clears a provider start failure when its still-running boot attachment succeeds', async () => {
    quietWarn();
    const { setup, running, release } = gatedSetup();
    const { runtime } = host([{ id: 'prov-a', provides: true, enabled: true, setup }]);
    const boot = runtime.attachEnabledPluginsAtBoot();
    await running;
    const id = { id: 'prov-a' };
    try {
      expect(await runtime.loadProviderPlugins({ pluginIds: [id.id] }, { timeoutMs: 10 })).toEqual([]);
      expect(runtime.pluginStartFailure(id)).toBeDefined();
    } finally {
      release();
      await boot;
    }
    expect(runtime.pluginLoadedVersion(id)).toBe('1.0.0');
    expect(runtime.pluginStartFailure(id)).toBeUndefined();
    await runtime.dispose({}, {});
  });

  it('replaces a joining wait timeout with the attachment failure even if the host clock fails', async () => {
    quietWarn();
    const { setup: wait, running, release } = gatedSetup();
    const setup = async (sdk: PluginSdk) => { await wait(sdk); throw new Error('Setup failed'); };
    let invalidClock = false;
    const { runtime } = host([{ id: 'prov-a', provides: true, enabled: true, setup }], {
      nowMs: () => invalidClock ? NaN : 0,
    });
    const boot = runtime.attachEnabledPluginsAtBoot();
    await running;
    try {
      expect(await runtime.loadProviderPlugins({ pluginIds: ['prov-a'] }, { timeoutMs: 10 })).toEqual([]);
      expect(runtime.pluginStartFailure({ id: 'prov-a' })).toMatchObject({ code: 'PLUGIN_PROVIDER_LOAD_TIMEOUT' });
    } finally {
      invalidClock = true;
      release();
      await boot;
    }
    expect(runtime.pluginStartFailure({ id: 'prov-a' })).toMatchObject({
      code: 'PLUGIN_SETUP_FAILED', at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    await runtime.dispose({}, {});
  });

  it('leaves a newer load running when the boot load it replaced then fails', async () => {
    const spy = quietWarn();
    const { setup: slow, running, release } = gatedSetup();
    let calls = 0;
    const setup = (sdk: PluginSdk) => (++calls === 1 ? slow(sdk) : registerProvider(sdk));
    const { runtime } = host([{ id: 'prov-a', provides: true, enabled: true, setup }]);
    const boot = runtime.attachEnabledPluginsAtBoot();
    await running;
    await runtime.onPluginEnabled('prov-a');
    release();
    await boot;
    // The replaced load did fail (boot logs it) without switching off its replacement.
    expect(spy).toHaveBeenCalledOnce();
    expect(runtime.pluginLoadedVersion({ id: 'prov-a' })).toBe('1.0.0');
    expect(runtime.providerContributions.list({}).map((row) => row.pluginId)).toEqual(['prov-a']);
    await runtime.dispose({}, {});
  });

  it('boot attaches enabled providers without a preloading request', async () => {
    const { runtime, importModule } = host([
      { id: 'prov-a', provides: true, enabled: true },
      { id: 'plain', provides: false, enabled: true },
    ]);
    await runtime.attachEnabledPluginsAtBoot();
    expect(importModule.mock.calls).toEqual([['entry:prov-a'], ['entry:plain']]);
    expect(runtime.pluginLoadedVersion({ id: 'prov-a' })).toBe('1.0.0');
    await runtime.dispose({}, {});
  });

  it('quarantines one of two enabled plugins that claim the same provider at boot, durably and with a logged reason', async () => {
    const spy = quietWarn();
    const { runtime, repo } = host([
      { id: 'prov-a', provides: true, enabled: true },
      { id: 'prov-b', provides: true, enabled: true },
    ]);
    await runtime.attachEnabledPluginsAtBoot();
    const rows = await repo.listAll();
    const off = rows.filter((row) => !row.enabled).map((row) => row.pluginId);
    expect(off).toHaveLength(1);
    const lines = spy.mock.calls.map((call) => String(call[0]));
    expect(lines.filter((line) => line.startsWith(`[plugin-runtime] '${off[0]}' quarantined at boot: `))).toHaveLength(1);
    await runtime.dispose({}, {});
  });

  it('attaches nothing at boot when the conflict pass cannot finish, and logs why', async () => {
    const spy = quietWarn();
    // Boot reads activations for its own list (call 1), then the conflict pass reads them again (call 2).
    const { reporter, reports } = recording();
    const { runtime, importModule, repo } = host([{ id: 'plain', provides: false, enabled: true }], { failListAllCall: 2, runtime: { reporter } });
    await runtime.attachEnabledPluginsAtBoot();
    expect(importModule).not.toHaveBeenCalled();
    expect(await repo.getActivation({ pluginId: 'plain', workspaceId: WS })).toMatchObject({ enabled: true });
    expect(runtime.pluginStartFailure({ id: 'plain' })).toMatchObject({
      code: 'PLUGIN_BOOT_CHECK_FAILED', reason: 'The plugin could not start because the boot conflict check failed.',
    });
    expect(spy.mock.calls).toContainEqual(['[plugin-runtime] boot conflict check failed, no plugin attached (error ERR-1111-1111-1111-0001)']);
    expect(reports).toHaveLength(1);
    await runtime.dispose({}, {});
  });
  it('enabling a provider plugin after boot imports and loads it', async () => {
    const { runtime, importModule } = host([{ id: 'prov-a', provides: true, enabled: true }]);
    await expect(runtime.onPluginEnabled('prov-a')).resolves.toBeUndefined();
    expect(importModule).toHaveBeenCalledExactlyOnceWith('entry:prov-a');
    expect(runtime.pluginLoadedVersion({ id: 'prov-a' })).toBe('1.0.0');
    await runtime.dispose({}, {});
  });

  it('leaves a disabled plugin that would clash at boot untouched: only enabled plugins are quarantined', async () => {
    const spy = quietWarn();
    const { runtime, repo } = host([
      { id: 'prov-a', provides: true, enabled: true },
      { id: 'prov-b', provides: true, enabled: false },
    ]);
    await runtime.attachEnabledPluginsAtBoot();
    const rows = await repo.listAll();
    expect(rows.map(({ pluginId, enabled, quarantineReason }) => ({ pluginId, enabled, quarantineReason }))).toEqual([
      { pluginId: 'prov-a', enabled: true, quarantineReason: undefined },
      { pluginId: 'prov-b', enabled: false, quarantineReason: undefined },
    ]);
    expect(spy.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('quarantined at boot'))).toEqual([]);
    await runtime.dispose({}, {});
  });

  it('first boot enables a bundled plugin that has no row, attaches it once, and skips ids that are not bundled', async () => {
    const { runtime, importModule, repo } = host([{ id: 'plain', provides: false, enabled: null }], { runtime: { bundledEnabledIds: ['plain', 'ghost'] } });
    await runtime.attachEnabledPluginsAtBoot();
    expect(await repo.getActivation({ workspaceId: WS as never, pluginId: 'plain' })).toMatchObject({ version: '1.0.0', enabled: true });
    expect(await repo.getActivation({ workspaceId: WS as never, pluginId: 'ghost' })).toBeNull();
    // Enabled by the initializer, so the re-attach loop must not import it a second time.
    expect(importModule.mock.calls).toEqual([['entry:plain']]);
    expect(runtime.pluginLoadedVersion({ id: 'plain' })).toBe('1.0.0');
    await runtime.dispose({}, {});
  });

  it('reports a bundled plugin whose first enable fails by id, leaves it without a row and attaches nothing', async () => {
    const spy = quietWarn();
    const { reporter, reports } = recording();
    const { runtime, repo } = host([{ id: 'plain', provides: false, enabled: null, setup: () => { throw new Error('setup exploded'); } }], { runtime: { bundledEnabledIds: ['plain'], reporter } });
    await runtime.attachEnabledPluginsAtBoot();
    expect(spy.mock.calls.map((call) => call[0])).toContain("[plugin-runtime] Could not initialize bundled plugin 'plain'. (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
    expect(await repo.getActivation({ workspaceId: WS as never, pluginId: 'plain' })).toBeNull();
    expect(runtime.pluginLoadedVersion({ id: 'plain' })).toBeUndefined();
    await runtime.dispose({}, {});
  });

  it('logs and carries on with no bundled defaults when bundled discovery fails', async () => {
    const spy = quietWarn();
    const root = await mkdtemp(path.join(os.tmpdir(), 'prov-boot-'));
    // A file where the install directory should be: listing it fails with ENOTDIR, not ENOENT.
    const installDir = path.join(root, 'plugins');
    await writeFile(installDir, 'not a directory');
    const { reporter, reports } = recording();
    try {
      const { runtime, importModule, repo } = host([{ id: 'plain', provides: false, enabled: null }], { runtime: { bundledEnabledIds: ['plain'], installDir, reporter } });
      await runtime.attachEnabledPluginsAtBoot();
      expect(spy.mock.calls.map((call) => call[0])).toContain('[plugin-runtime] Could not discover bundled plugins. Chart providers remain unavailable. (List installed plugin packages) (error ERR-1111-1111-1111-0001)');
      expect(reports).toHaveLength(1);
      expect(await repo.getActivation({ workspaceId: WS as never, pluginId: 'plain' })).toBeNull();
      expect(importModule).not.toHaveBeenCalled();
      await runtime.dispose({}, {});
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not re-attach at boot while an install holds the lock, and logs the refusal by id', async () => {
    const spy = quietWarn();
    const root = await mkdtemp(path.join(os.tmpdir(), 'prov-boot-'));
    const installDir = path.join(root, 'plugins');
    await mkdir(`${installDir}-install-lock`, { recursive: true });
    const { reporter, reports } = recording();
    try {
      const { runtime, importModule } = host([{ id: 'plain', provides: false, enabled: true }], { runtime: { installDir, reporter } });
      await runtime.attachEnabledPluginsAtBoot();
      expect(importModule).not.toHaveBeenCalled();
      expect(runtime.pluginLoadedVersion({ id: 'plain' })).toBeUndefined();
      expect(spy.mock.calls.map((call) => String(call[0]))).toContain("[plugin-runtime] boot re-attach failed for 'plain' (error ERR-1111-1111-1111-0001)");
      expect(reports).toHaveLength(1);
      await runtime.dispose({}, {});
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('logs an enabled row whose plugin discovery no longer finds and still attaches the others', async () => {
    const spy = quietWarn();
    const { reporter, reports } = recording();
    const { runtime, importModule, repo } = host([{ id: 'plain', provides: false, enabled: true }], { runtime: { reporter } });
    await repo.save({ pluginId: 'gone', workspaceId: WS as never, version: '1.0.0', enabled: true, updatedAt: '2026-11-27T00:00:00.000Z' });
    await runtime.attachEnabledPluginsAtBoot();
    expect(importModule.mock.calls).toEqual([['entry:plain']]);
    expect(runtime.pluginLoadedVersion({ id: 'plain' })).toBe('1.0.0');
    expect(spy.mock.calls.map((call) => String(call[0]))).toContain("[plugin-runtime] boot re-attach failed for 'gone' (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
    await runtime.dispose({}, {});
  });
  it('lists what a disabled plugin would clash with, from a fresh discovery', async () => {
    const { runtime } = host([
      { id: 'prov-a', provides: true, enabled: true },
      { id: 'prov-b', provides: true, enabled: false },
    ]);
    const conflicts = await runtime.listPluginConflicts();
    expect([...conflicts.keys()]).toEqual(['prov-b']);
    expect(conflicts.get('prov-b')).toEqual([expect.objectContaining({ heldBy: 'prov-a' })]);
    await runtime.dispose({}, {});
  });

  it('refuses to enable the newer of two clashing plugins before importing it', async () => {
    const { runtime, importModule } = host([
      { id: 'plain-a', provides: false, enabled: true },
      { id: 'prov-a', provides: true, enabled: true },
      { id: 'prov-b', provides: true, enabled: true },
    ]);
    const refused = await runtime.onPluginEnabled('prov-b').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PluginConflictError);
    expect(refused).toMatchObject({ pluginId: 'prov-b', conflicts: [expect.objectContaining({ heldBy: 'prov-a' })] });
    // The non-clashing plugin still enables through the same gate.
    await runtime.onPluginEnabled('plain-a');
    expect(importModule.mock.calls).toEqual([['entry:plain-a']]);
    await runtime.dispose({}, {});
  });
});
