import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgentPluginLifecycle } from '../../index.js';
import { createAgentPluginLayout } from '../../layout.js';
import type { AgentPluginIdentityAdmission } from '../../ports.js';
import { ports } from '../test-support.js';
import { forceRemove } from '../fixtures/force-remove.js';
import type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await forceRemove(root); });

function packageOf(name: string, { id, version }: { id?: string; version?: string } = {}) {
  const text = JSON.stringify({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name, ...(version ? { version } : {}),
    ...(id ? { extensions: { 'org.example.host': { id } } } : {}),
  });
  const archive = Buffer.from(text);
  const opened: string[] = [];
  const entry = (entryPath: string, body: Buffer): AgentPluginArchiveEntry => ({
    kind: 'file', entryPath, async *openReadStream() { opened.push(entryPath); yield body; },
  });
  const archiveReader: AgentPluginArchiveReaderPort = { async *entries() {
    yield entry('plugin.json', archive);
    yield entry('payload.bin', Buffer.from('payload'));
  } };
  return { archive, archiveReader, expectedSha256: createHash('sha256').update(archive).digest('hex'), opened };
}

async function fixture(optional: { identityAdmissionBatch?: NonNullable<Parameters<typeof createAgentPluginLifecycle>[1]>['identityAdmissionBatch'] } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'plugin-batch-')); roots.push(root);
  const layout = createAgentPluginLayout({ root });
  const manifestReads: string[] = [];
  const filesystem = { ...ports.filesystem, readFile: ((...args: Parameters<typeof ports.filesystem.readFile>) => {
    // Identity reads are of published packages; the staging copy is read once to index it.
    const file = String(args[0]);
    if (file.endsWith('plugin.json') && !file.includes(`${path.sep}staging${path.sep}`)) manifestReads.push(file);
    return ports.filesystem.readFile(...args);
  }) as typeof ports.filesystem.readFile };
  const api = createAgentPluginLifecycle({ ...ports, layout, filesystem }, { onEvent: () => undefined, ...optional });
  return { root, layout, api, manifestReads };
}

const workspaceId = 'site';

describe('batched install', () => {
  it('reads each installed identity once for the whole batch and still refuses duplicate ids', async () => {
    const { layout, api, manifestReads } = await fixture();
    for (const name of ['one', 'two']) await api.installAgentPlugin({ layout, workspaceId, ...packageOf(name) });
    manifestReads.length = 0;

    const results = await api.installAgentPluginBatch({ layout, workspaceId, run: async install => {
      const installed = [];
      for (const item of [packageOf('three', { id: 'acme/three' }), packageOf('four'), packageOf('five')]) {
        installed.push((await install({ layout, workspaceId, ...item })).pluginId);
      }
      // Claims an id that only this batch has installed.
      await expect(install({ layout, workspaceId, ...packageOf('copy', { id: 'acme/three' }) })).rejects.toMatchObject({ code: 'PLUGIN_ID_CONFLICT' });
      return installed;
    } });

    expect(results).toEqual(['three', 'four', 'five']);
    expect(manifestReads).toHaveLength(2);
  });

  it('refuses an install aimed at another workspace', async () => {
    const { layout, api } = await fixture();
    await api.installAgentPluginBatch({ layout, workspaceId, run: async install => {
      await expect(async () => install({ layout, workspaceId: 'other', ...packageOf('one') }))
        .rejects.toThrow('A batched install must target the workspace its batch was opened for.');
    } });
  });

  it('admits every install of a batch through the host batch admission', async () => {
    const admitted: string[] = [];
    let batches = 0;
    const admit: AgentPluginIdentityAdmission = ({ localId, run }) => { admitted.push(localId); return run(); };
    const { layout, api } = await fixture({ identityAdmissionBatch: ({ run }) => { batches += 1; return run(admit); } });
    await api.installAgentPluginBatch({ layout, workspaceId, run: async install => {
      await install({ layout, workspaceId, ...packageOf('one') });
      await install({ layout, workspaceId, ...packageOf('two') });
    } });
    expect([batches, admitted]).toEqual([1, ['one', 'two']]);
  });

  it('seeds a bundled catalog inside one host admission batch', async () => {
    const admitted: string[] = [];
    let batches = 0;
    const admit: AgentPluginIdentityAdmission = ({ localId, run }) => { admitted.push(localId); return run(); };
    const { root, layout, api } = await fixture({ identityAdmissionBatch: ({ run }) => { batches += 1; return run(admit); } });
    const sourceRoot = path.join(root, 'bundled');
    for (const name of ['alpha', 'beta']) {
      await mkdir(path.join(sourceRoot, name), { recursive: true });
      await writeFile(path.join(sourceRoot, name, 'plugin.json'), packageOf(name).archive);
    }
    const seeded = await api.seedBundledAgentPlugins({ layout, workspaceId, sourceRoot });
    expect(seeded.outcomes.map(outcome => outcome.status)).toEqual(['seeded', 'seeded']);
    expect([batches, admitted]).toEqual([1, ['alpha', 'beta']]);
  });
});

describe('archive identity', () => {
  it("reads a package's id and version from its manifest alone, writing nothing", async () => {
    const { root, api } = await fixture();
    const item = packageOf('charts', { id: 'acme/charts', version: '2.1.0' });
    expect(await api.readAgentPluginArchiveIdentity(item)).toEqual({
      pluginId: 'charts', id: 'acme/charts', version: '2.1.0', archiveDigest: item.expectedSha256,
    });
    expect(item.opened).toEqual(['plugin.json']);
    expect(await readdir(root)).toEqual([]);
  });

  it('refuses unverified bytes and an archive without a manifest', async () => {
    const { api } = await fixture();
    const item = packageOf('charts');
    await expect(api.readAgentPluginArchiveIdentity({ ...item, expectedSha256: '0'.repeat(64) })).rejects.toMatchObject({ code: 'DIGEST_MISMATCH' });
    await expect(api.readAgentPluginArchiveIdentity({ ...item, archiveReader: { async *entries() {} } }))
      .rejects.toMatchObject({ code: 'MANIFEST_MISSING' });
    expect(item.opened).toEqual([]);
  });
});

it('single installs reuse unchanged admitted manifests and still see their publisher ids', async () => {
  const { layout, api, manifestReads } = await fixture();
  const first = await api.installAgentPlugin({ layout, workspaceId, ...packageOf('one', { id: 'acme/one' }) });
  await api.installAgentPlugin({ layout, workspaceId, ...packageOf('two') });
  manifestReads.length = 0;
  await api.installAgentPlugin({ layout, workspaceId, ...packageOf('three') });
  await expect(api.installAgentPlugin({ layout, workspaceId, ...packageOf('copy', { id: 'acme/one' }) }))
    .rejects.toMatchObject({ code: 'PLUGIN_ID_CONFLICT' });
  expect(manifestReads).not.toContain(path.join(first.packageRoot, 'plugin.json'));
});
