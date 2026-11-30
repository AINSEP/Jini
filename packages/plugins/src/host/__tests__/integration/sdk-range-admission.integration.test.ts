import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discoverPlugins } from '../../node/discovery.js';
import { loadPlugin } from '../../node/loader.js';
import {
  digestSitePluginSnapshot, installSitePlugin, previewSitePluginInstall, type PluginInstallDeps,
} from '../../node/install.js';
import { PLUGIN_MANIFEST_FILENAME } from '../../plugin-format.js';
import type { PluginManifest } from '../../manifest.js';
import { manifestHost, tierPolicy } from '../support/fixture-bindings.js';

const roots: string[] = [];
const message = "'sdkRange' must be a non-empty semver range with no empty || alternatives (e.g. ^0.1.0)";

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixtureRoot(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plugin-sdk-admission-'));
  roots.push(root);
  return root;
}

function manifest(required: { id: string; sdkRange: string }): PluginManifest {
  return {
    ...required, name: 'SDK Fixture', version: '1.0.0', engine: 1,
    tier: 'tier-1', capabilities: [], hooks: [], fields: [], integrity: {},
  };
}

function installFixture(required: { root: string; sdkRange: string }) {
  const files = new Map([[PLUGIN_MANIFEST_FILENAME, Buffer.from(JSON.stringify(manifest({ id: 'candidate', sdkRange: required.sdkRange })))]]);
  const deps: PluginInstallDeps = {
    ...manifestHost, installDir: path.join(required.root, 'plugins'), builtInIds: [], tierPolicy,
    archiveReader: async () => files, repo: { listAll: async () => [] }, conflicts: async () => [],
  };
  return { deps, archive: new Uint8Array([1]), expectedDigest: digestSitePluginSnapshot({ files }) };
}

it.each(['', ' \t', 'not a range', '>=99.0.0 ||'])
('discovery keeps invalid SDK declarations visible but unusable: %j', async sdkRange => {
  const installDir = await fixtureRoot({});
  const candidate = manifest({ id: 'candidate', sdkRange });
  const versionDir = path.join(installDir, candidate.id, candidate.version);
  await mkdir(versionDir, { recursive: true });
  await writeFile(path.join(versionDir, PLUGIN_MANIFEST_FILENAME), JSON.stringify(candidate));
  const records = await discoverPlugins({
    ...manifestHost, tierPolicy, installDir, builtIns: [
      { manifest: manifest({ id: 'valid', sdkRange: '*' }) },
      { manifest: manifest({ id: 'invalid', sdkRange }) },
    ],
  });
  for (const id of ['candidate', 'invalid']) {
    const record = records.find(record => record.id === id);
    expect(record).toMatchObject({ id, status: 'invalid', errors: [{ code: 'MANIFEST_MALFORMED', file: null, message }] });
    expect(record?.manifest).toBeUndefined();
  }
  expect(records.find(record => record.id === 'valid')).toMatchObject({ status: 'valid', errors: [] });
  expect(records).toHaveLength(3);
});

it.each(['', ' \t', 'not a range', '>=99.0.0 ||'])
('preview reports the shared SDK declaration diagnostic: %j', async sdkRange => {
  const root = await fixtureRoot({});
  await expect(previewSitePluginInstall(installFixture({ root, sdkRange }))).rejects.toMatchObject({
    code: 'PLUGIN_MANIFEST_INVALID', message,
  });
  expect(await readdir(root)).toEqual([]);
});

it.each(['', ' \t', '>=99.0.0 ||'])
('installation rejects an implicit-any SDK declaration before publishing files: %j', async sdkRange => {
  const root = await fixtureRoot({});
  await expect(installSitePlugin(installFixture({ root, sdkRange }))).rejects.toMatchObject({
    code: 'PLUGIN_MANIFEST_INVALID', message,
  });
  expect(await readdir(root)).toEqual([]);
});

it('an explicit wildcard still installs a declarative plugin', async () => {
  const root = await fixtureRoot({});
  const input = installFixture({ root, sdkRange: '*' });
  await expect(installSitePlugin(input)).resolves.toMatchObject({ id: 'candidate', hasCode: false });
  const records = await discoverPlugins({ ...manifestHost, tierPolicy, installDir: input.deps.installDir, builtIns: [] });
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ status: 'valid', errors: [], manifest: { sdkRange: '*' } });
});

it.each([
  { sdkRange: '^0.1.0', runtimeSdkVersion: '0.1.9', loaded: true },
  { sdkRange: '^0.1.0', runtimeSdkVersion: '0.2.0', loaded: false },
  { sdkRange: '^0.1.0 || ^0.2.0', runtimeSdkVersion: '0.2.0', loaded: true },
  { sdkRange: '^0.1.0 || ^0.2.0', runtimeSdkVersion: '0.3.0', loaded: false },
])('enforces $sdkRange against SDK $runtimeSdkVersion before import', async ({ sdkRange, runtimeSdkVersion, loaded }) => {
  const events: string[] = [];
  const digest = `sha256-${'ab'.repeat(32)}`;
  const result = await loadPlugin({
    pluginSdkBinding: { ...manifestHost.pluginSdkBinding, runtimeSdkVersion },
    record: { id: 'candidate', name: 'SDK Fixture', version: '1.0.0', source: 'site', status: 'valid', errors: [] },
    manifest: { ...manifest({ id: 'candidate', sdkRange }), tier: 'tier-3', integrity: { 'server/index.mjs': digest } },
    entryPath: '/plugins/candidate/1.0.0/server/index.mjs', tierPolicy,
    verifyDigest: async () => { events.push('integrity'); return digest; },
    importModule: async () => {
      events.push('import');
      return { exported: manifestHost.pluginSdkBinding.definePlugin({ setup() { events.push('setup'); } }) };
    },
    coreDeps: {
      getCurrentEntry() { throw new Error('This fixture has no entry hook.'); },
      writeExtField() { throw new Error('This fixture has no field writes.'); },
      attachFilter() { throw new Error('This fixture has no attached filters.'); },
    },
  });
  expect(result).toEqual(loaded ? { loaded: true } : { loaded: false, reason: 'SDK_RANGE_UNSATISFIED' });
  expect(events).toEqual(loaded ? ['integrity', 'import', 'setup'] : ['integrity']);
});
