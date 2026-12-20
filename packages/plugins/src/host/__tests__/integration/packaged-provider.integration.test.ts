import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { loadPackagedProviderPlugin, loadPackagedProviderPlugins } from '../../node/packaged-provider.js';

const source = `export default { definition: { setup(sdk) {
  sdk.providers.register({ contract: 'fixture', id: 'sample', contractVersion: 1,
    factory(input, options) { return { port: { read: () => input.value }, dispose: options.close }; }
  });
} } };`;

async function fixture(overrides: Record<string, unknown> = {}, code = source) {
  const root = await mkdtemp(path.join(tmpdir(), 'jini-packaged-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const entryPath = path.join(root, 'server', 'index.mjs');
  const manifestPath = path.join(root, 'jini.plugin.json');
  await mkdir(path.dirname(entryPath));
  await writeFile(entryPath, code);
  await writeFile(manifestPath, JSON.stringify({
    id: 'sample-plugin', name: 'Sample', version: '1.0.0', sdkRange: '^1.0.0', engine: 1, tier: 'tier-3',
    extensions: { jini: { id: 'jini/sample-plugin' } },
    capabilities: ['providers.register'], hooks: [], fields: [],
    contributes: { providers: [{ contract: 'fixture', id: 'sample', contractVersion: 1 }] },
    integrity: { 'server/index.mjs': 'sha256-' + createHash('sha256').update(code).digest('hex') },
    ...overrides,
  }));
  return { entryPath, required: { manifestPath, hostSdkVersion: '1.0.0', contract: 'fixture', id: 'sample', settings: { value: 42 } } };
}

it('loads one validated provider and disposes it once', async () => {
  const { required } = await fixture();
  const close = vi.fn();
  const resource = await loadPackagedProviderPlugin(required, { factoryOptions: { close } });
  try { expect((resource.port as { read(): number }).read()).toBe(42); }
  finally { await resource.dispose({}); }
  await resource.dispose({});
  expect(close).toHaveBeenCalledTimes(1);
});

it('runs setup once for both provider contracts and closes both leases once', async () => {
  const contracts = ['fixture', 'telemetry'];
  const { required } = await fixture({
    contributes: { providers: contracts.map(contract => ({ contract, id: 'sample', contractVersion: 1 })) },
  }, `
    let setups = 0;
    export default { definition: { setup(sdk) {
      const setupNumber = ++setups;
      for (const contract of ['fixture', 'telemetry']) {
        sdk.providers.register({ contract, id: 'sample', contractVersion: 1,
          factory(input, options) {
            return { port: { setupNumber }, dispose: () => options.close(contract) };
          },
        });
      }
    } } };
  `);
  const close = vi.fn();
  const host = await loadPackagedProviderPlugins({
    ...required, contracts: contracts.map(contract => ({ contract, validate: () => undefined })),
  }, { factoryOptions: { close } });
  try {
    expect([...host.ports]).toEqual([['fixture', { setupNumber: 1 }], ['telemetry', { setupNumber: 1 }]]);
  } finally {
    await host.dispose();
    await host.dispose();
  }
  expect(close.mock.calls).toEqual([['fixture'], ['telemetry']]);
});

it('preserves the validator reason and releases the refused port', async () => {
  const { required } = await fixture();
  const close = vi.fn();
  await expect(loadPackagedProviderPlugin(required, { factoryOptions: { close }, validate: () => 'expected a writer' }))
    .rejects.toMatchObject({ code: 'PROVIDER_PLUGIN_PORT_INVALID', message: "fixture provider 'sample' is invalid: expected a writer" });
  expect(close).toHaveBeenCalledTimes(1);
});

it('distinguishes an unreadable manifest from malformed JSON', async () => {
  const { required } = await fixture();
  const { manifestPath } = required;
  await rm(manifestPath);
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_MANIFEST_UNREADABLE', manifestPath, message: `Could not read the provider plugin manifest at ${manifestPath}.`,
  });
  await writeFile(manifestPath, '{');
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_MANIFEST_INVALID', manifestPath, message: `Provider plugin manifest ${manifestPath} is invalid: malformed JSON.`,
  });
});

it.each([{ capabilities: ['content.read'] }, { contentTypes: [{ key: 'post' }] }])('rejects non-provider declarations %j', async overrides => {
  const { required } = await fixture(overrides);
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_MANIFEST_INVALID', message: expect.stringContaining('is invalid: '),
  });
});

it('identifies a missing server entry before hashing', async () => {
  const { required, entryPath } = await fixture();
  await rm(entryPath);
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_ENTRY_MISSING', message: 'Provider plugin sample-plugin has no server/index.mjs next to its manifest.',
  });
});

it('refuses an entry without digest coverage', async () => {
  const { required } = await fixture({ integrity: {} });
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({ code: 'PROVIDER_PLUGIN_INTEGRITY_FAILED' });
});

it('checks integrity before SDK compatibility and both before evaluation', async () => {
  const code = "throw new Error('evaluated too early')";
  const { required, entryPath } = await fixture({ sdkRange: '^9.0.0' }, code);
  await writeFile(entryPath, code + ';');
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({ code: 'PROVIDER_PLUGIN_INTEGRITY_FAILED' });
  await writeFile(entryPath, code);
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_SDK_RANGE_UNSATISFIED', message: 'Provider plugin sample-plugin needs plugin SDK ^9.0.0; this host provides 1.0.0.',
  });
});

it('distinguishes an import failure from a missing file', async () => {
  const { required } = await fixture({}, "throw new Error('import failed')");
  await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_LOAD_FAILED', message: 'Provider plugin sample-plugin could not import server/index.mjs.',
  });
});

it('rejects null ports by default and closes the factory resource', async () => {
  const { required } = await fixture({}, source.replace('{ read: () => input.value }', 'null'));
  const close = vi.fn();
  await expect(loadPackagedProviderPlugin(required, { factoryOptions: { close } })).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_PORT_INVALID', message: "fixture provider 'sample' is invalid: expected a non-null object",
  });
  expect(close).toHaveBeenCalledTimes(1);
});

it('reports the caller’s manifest path when a selected provider is absent', async () => {
  const { required } = await fixture();
  const manifestPath = path.join(path.dirname(required.manifestPath), 'provider.json');
  await rename(required.manifestPath, manifestPath);
  await expect(loadPackagedProviderPlugin({ ...required, manifestPath, id: 'absent' })).rejects.toMatchObject({
    code: 'PROVIDER_PLUGIN_NOT_CONTRIBUTED', manifestPath, pluginId: 'sample-plugin',
  });
});
