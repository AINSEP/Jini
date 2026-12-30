import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInstallModule, type InstallAgentPluginOptional } from '../../install.js';
import { createAgentPluginLayout } from '../../layout.js';
import { createSetEnabledModule } from '../../set-enabled.js';
import { createResolveAgentPluginRefsModule } from '../../resolve-agent-plugin-refs.js';
import { createUninstallModule } from '../../uninstall.js';
import { ports } from '../test-support.js';
import { forceRemove } from '../fixtures/force-remove.js';
import type { AgentPluginArchiveReaderPort } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await forceRemove(root); });

interface Options extends InstallAgentPluginOptional { version?: string; author?: unknown; id?: string }

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'publisher-change-')); roots.push(root);
  const layout = createAgentPluginLayout({ root });
  const hostPorts = { ...ports, layout, onEvent: () => {} };
  const installer = createInstallModule(hostPorts);
  const workspaceRoot = layout.forWorkspace({ workspaceId: 'site' }).root;
  function install({ version = '1.0.0', author, id, ...options }: Options = {}) {
    const archive = Buffer.from(JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'notes', version,
      ...(author === undefined ? {} : { author }), ...(id ? { extensions: { 'org.example.host': { id } } } : {}) }));
    const reader: AgentPluginArchiveReaderPort = { async *entries() {
      yield { kind: 'file', entryPath: 'plugin.json', declaredSize: archive.length, executable: false, async *openReadStream() { yield archive; } };
    } };
    return installer.installAgentPlugin({ archive, expectedSha256: createHash('sha256').update(archive).digest('hex'), archiveReader: reader, layout, workspaceId: 'site' }, options);
  }
  const listed = async () => (await createResolveAgentPluginRefsModule(hostPorts).listInstalledPlugins(workspaceRoot)).map(plugin => plugin.publisherChange);
  const enable = (enabled = true) => createSetEnabledModule(hostPorts).setAgentPluginEnabled({ workspaceId: 'site', pluginId: 'notes', enabled, actor: 'owner' });
  return { layout, install, listed, enable, hostPorts, workspaceRoot };
}

describe('a replacement from another publisher', () => {
  it('is reported by the install, the installed listing and activation, and is not refused', async () => {
    const { install, listed, enable } = await fixture();
    expect((await install({ author: { name: 'Alpha Tools' } })).publisherChange).toBeUndefined();
    const change = { previousPublisher: 'Alpha Tools', newPublisher: 'Beta Works' };
    expect((await install({ version: '2.0.0', author: 'Beta Works' })).publisherChange).toEqual(change);
    expect(await listed()).toEqual([change]);
    expect((await enable()).publisherChange).toEqual(change);
    expect((await enable(false)).publisherChange).toBeUndefined();
    // Installing the same bytes again must not forget the notice.
    expect((await install({ version: '2.0.0', author: 'Beta Works' })).publisherChange).toEqual(change);
    expect(await listed()).toEqual([change]);
  });

  it('names publisher ids when both revisions declare one', async () => {
    const { install } = await fixture();
    await install({ author: 'Someone' });
    // A first declared id names no earlier publisher, and the author did not change.
    expect((await install({ version: '2.0.0', author: 'Someone', id: 'alpha/notes' })).publisherChange).toBeUndefined();
    expect((await install({ version: '3.0.0', author: 'Another', id: 'alpha/notes' })).publisherChange).toBeUndefined();
  });

  it('says nothing for the same publisher, an unnamed one, or after an uninstall', async () => {
    const { install, listed, layout, hostPorts } = await fixture();
    await install({ author: 'Alpha' });
    expect((await install({ version: '2.0.0', author: 'Alpha' })).publisherChange).toBeUndefined();
    expect((await install({ version: '3.0.0' })).publisherChange).toBeUndefined();
    await install({ version: '4.0.0', author: 'Alpha' });
    await install({ version: '5.0.0', author: 'Beta' });
    await createUninstallModule(hostPorts).uninstallAgentPlugin({ layout, workspaceId: 'site', pluginId: 'notes' });
    await expect(readdir(layout.forWorkspace({ workspaceId: 'site' }).pluginPackagesDir({ pluginId: 'notes' }))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await install({ version: '5.0.0', author: 'Beta' })).publisherChange).toBeUndefined();
    expect(await listed()).toEqual([undefined]);
  });
});
