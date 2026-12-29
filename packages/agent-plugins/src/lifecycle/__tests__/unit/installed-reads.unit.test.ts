import { expect, test } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AgentPluginNotInstalledError, createAgentPluginLayout, createAgentPluginLifecycle } from '../../index.js';
import { createResolveAgentPluginRefsModule } from '../../resolve-agent-plugin-refs.js';
import { createSetEnabledModule } from '../../set-enabled.js';
import { ports } from '../test-support.js';
import { forceRemove } from '../fixtures/force-remove.js';
import type { AgentPluginArchiveReaderPort } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

/** Cost is proved by counting the reads made through the injected filesystem port. */
const workspaceId = 'workspace-a';
type Layout = ReturnType<typeof createAgentPluginLayout>;

function archiveInput(layout: Layout, pluginId: string, extension?: { provides: string[] }) {
  const files = {
    'plugin.json': JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: pluginId, version: '1.0.0',
      ...(extension && { extensions: { [ports.extensionNamespace]: extension } }) }),
    [`skills/${pluginId}/SKILL.md`]: `# ${pluginId}\nGuidance.`,
  };
  const archive = Buffer.from(JSON.stringify(files));
  const archiveReader: AgentPluginArchiveReaderPort = { async *entries() {
    for (const [entryPath, text] of Object.entries(files)) yield { kind: 'file', entryPath, openReadStream: async function* () { yield Buffer.from(text); } };
  } };
  return { archive, archiveReader, expectedSha256: createHash('sha256').update(archive).digest('hex'), layout, workspaceId };
}

async function withCountedPlugins(pluginIds: readonly string[], run: (h: ReturnType<typeof harness>) => Promise<void>, { provider }: { provider?: string } = {}) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-reads-'));
  try {
    const h = harness(createAgentPluginLayout({ root: path.join(temp, 'plugins') }));
    for (const pluginId of pluginIds) await h.api.installAgentPlugin(archiveInput(h.layout, pluginId, pluginId === provider ? { provides: ['cap:test'] } : undefined));
    h.clear();
    await run(h);
  } finally { await forceRemove(temp); }
}

function harness(layout: Layout) {
  const reads: string[] = [];
  const failing = new Set<string>();
  const readFile = ports.filesystem.readFile;
  const readdir = ports.filesystem.readdir;
  const filesystem = {
    ...ports.filesystem,
    readFile: (async (...args: Parameters<typeof readFile>) => {
      const file = String(args[0]);
      if (path.basename(file) === 'plugin.json') {
        // .../<pluginId>/package/sha256/<digest>/plugin.json
        const pluginId = file.split(path.sep).slice(-5)[0]!;
        reads.push(`manifest:${pluginId}`);
        if (failing.delete(pluginId)) throw new Error('injected read fault');
      }
      return readFile(...args);
    }) as typeof readFile,
    readdir: ((...args: Parameters<typeof readdir>) => { reads.push(`dir:${String(args[0])}`); return readdir(...args); }) as typeof readdir,
  };
  const context = { ...ports, layout, filesystem };
  return {
    layout, context, failing,
    api: createAgentPluginLifecycle(context),
    workspaceRoot: layout.forWorkspace({ workspaceId }).root,
    manifests: () => reads.filter(read => read.startsWith('manifest:')).sort(),
    directoriesOf: (pluginId: string) => reads.filter(read => read.startsWith('dir:') && read.includes(`${path.sep}${pluginId}${path.sep}`)).length,
    directoryReads: (directory: string) => reads.filter(read => read.startsWith('dir:') && read.endsWith(directory.slice(layout.forWorkspace({ workspaceId }).root.length))).length,
    clear: () => { reads.length = 0; },
  };
}

const toggle = (pluginId: string, enabled: boolean) => ({ workspaceId, pluginId, enabled, actor: 'operator:alice' });

test('a toggle checks only the named plugin before the lock, and walks an unchanged package once per process', async () => {
  await withCountedPlugins(['alpha', 'beta', 'gamma'], async h => {
    const module = createSetEnabledModule(h.context);
    await expect(module.setAgentPluginEnabled(toggle('missing', true))).rejects.toThrow(AgentPluginNotInstalledError);
    expect(h.manifests()).toEqual([]);
    expect([h.directoriesOf('alpha'), h.directoriesOf('beta')]).toEqual([0, 0]);

    await module.setAgentPluginEnabled(toggle('alpha', false));
    expect(h.manifests()).toEqual(['manifest:alpha', 'manifest:beta', 'manifest:gamma']);
    h.clear();
    await module.setAgentPluginEnabled(toggle('alpha', true));
    expect(h.manifests()).toEqual([]);
  }, { provider: 'alpha' });
});

test('the installed index is shared, never keeps a failure, and follows a changed or removed package', async () => {
  await withCountedPlugins(['alpha', 'beta'], async h => {
    const { listInstalledPlugins } = createResolveAgentPluginRefsModule(h.context);
    const names = async () => (await listInstalledPlugins(h.workspaceRoot)).map(plugin => plugin.pluginId).sort();

    h.failing.add('beta');
    expect(await names()).toEqual(['alpha']);
    h.clear();
    expect(await Promise.all([names(), names()])).toEqual([['alpha', 'beta'], ['alpha', 'beta']]);
    expect(h.manifests()).toEqual(['manifest:beta']);

    // Another process edits one manifest in place.
    const [alpha] = await listInstalledPlugins(h.workspaceRoot, { pluginId: 'alpha' });
    const manifest = path.join(alpha!.packageRoot, 'plugin.json');
    await fs.chmod(manifest, 0o600);
    await fs.writeFile(manifest, (await fs.readFile(manifest, 'utf8')).replace('1.0.0"}', '1.0.1"}'));
    h.clear();
    expect((await listInstalledPlugins(h.workspaceRoot, { pluginId: 'alpha' }))[0]!.version).toBe('1.0.1');
    expect(h.manifests()).toEqual(['manifest:alpha']);

    // And removes it: a folder that is gone never comes from the cache.
    await forceRemove(alpha!.packageRoot);
    expect(await names()).toEqual(['beta']);
  });
});

test('a batch restore of 40 plugins lists once, reports each decision and writes only real changes', { timeout: 60_000 }, async () => {
  const ids = Array.from({ length: 40 }, (_, index) => `plugin-${String(index).padStart(2, '0')}`);
  await withCountedPlugins(ids, async h => {
    const decisions = [...ids.map(pluginId => ({ pluginId, enabled: pluginId !== 'plugin-00' })), { pluginId: 'missing', enabled: true }];
    const restore = () => h.api.setAgentPluginsEnabled({ workspaceId, actor: 'operator:alice', decisions });

    const outcomes = await restore();
    expect(outcomes.slice(0, 2)).toEqual([{ pluginId: 'plugin-00', enabled: false }, { pluginId: 'plugin-01', enabled: true }]);
    expect(outcomes[40]).toEqual({ pluginId: 'missing', error: expect.any(AgentPluginNotInstalledError) });
    expect(h.manifests()).toEqual(ids.map(id => `manifest:${id}`));
    // Its package store is read by the one listing and by its own locked re-read, not once per decision.
    expect(h.directoryReads(path.join(h.workspaceRoot, 'plugin-05', 'package', 'sha256'))).toBe(2);
    const recorded = await h.api.readAgentPluginActivations({ workspaceRoot: h.workspaceRoot });
    expect(Object.keys(recorded.plugins)).toEqual(['plugin-00']);

    await restore();
    expect(await h.api.readAgentPluginActivations({ workspaceRoot: h.workspaceRoot })).toEqual(recorded);
  });
});

test('installed state and the revision follow switches and removals without walking packages', async () => {
  await withCountedPlugins(['alpha', 'beta'], async h => {
    const workspaceRoot = h.workspaceRoot;
    const other = createAgentPluginLifecycle({ ...h.context });
    const first = await h.api.readAgentPluginsRevision({ workspaceRoot });
    expect(await other.readAgentPluginsRevision({ workspaceRoot })).toBe(first);

    await other.setAgentPluginEnabled(toggle('alpha', false));
    const switched = await h.api.readAgentPluginsRevision({ workspaceRoot });
    expect(switched).not.toBe(first);
    h.clear();
    expect(await h.api.isAgentPluginEnabled({ workspaceRoot, pluginId: 'alpha' })).toBe(false);
    expect(await h.api.isAgentPluginEnabled({ workspaceRoot, pluginId: 'beta' })).toBe(true);
    expect(await h.api.readAgentPluginsRevision({ workspaceRoot })).toBe(switched);
    expect(h.manifests()).toEqual([]);

    const state = await h.api.listInstalledAgentPluginsWithState({ workspaceRoot });
    expect(state.map(({ plugin, verdict }) => [plugin.pluginId, verdict.verdict]).sort()).toEqual([['alpha', 'inactive'], ['beta', 'active']]);

    await forceRemove(state.find(({ plugin }) => plugin.pluginId === 'beta')!.plugin.packageRoot);
    expect(await h.api.readAgentPluginsRevision({ workspaceRoot })).not.toBe(switched);
  });
});

test('the revision moves when a plugin is switched off and on again for one scope', async () => {
  await withCountedPlugins(['alpha'], async h => {
    const { workspaceRoot } = h;
    const switchForScope = (enabled: boolean) =>
      h.api.setScopeAgentPluginEnabled({ workspaceRoot, pluginScope: 'notes', pluginId: 'alpha', enabled, actor: 'test' });
    const first = await h.api.readAgentPluginsRevision({ workspaceRoot });
    await switchForScope(false);
    const off = await h.api.readAgentPluginsRevision({ workspaceRoot });
    expect(off).not.toBe(first);
    await switchForScope(true);
    expect(await h.api.readAgentPluginsRevision({ workspaceRoot })).not.toBe(off);
  });
});

test('one plugin, names alone and enabled-only reads open no more packages than asked for', async () => {
  await withCountedPlugins(['alpha', 'beta'], async h => {
    const workspaceRoot = h.workspaceRoot;
    await h.api.setAgentPluginEnabled(toggle('alpha', false));
    const fresh = createAgentPluginLifecycle({ ...h.context });
    h.clear();

    const names = await fresh.listInstalledAgentPluginNames({ workspaceRoot });
    expect(names.map(({ pluginId, verdict }) => [pluginId, verdict.verdict])).toEqual([['alpha', 'inactive'], ['beta', 'active']]);
    expect(h.manifests()).toEqual([]);

    const on = await fresh.listInstalledAgentPluginsWithState({ workspaceRoot }, { enabledOnly: true });
    expect(on.map(({ plugin }) => plugin.pluginId)).toEqual(['beta']);
    expect(h.manifests()).toEqual(['manifest:beta']);

    const one = await fresh.listInstalledAgentPluginsWithState({ workspaceRoot }, { pluginId: 'alpha' });
    expect(one.map(({ plugin, verdict }) => [plugin.pluginId, verdict.verdict])).toEqual([['alpha', 'inactive']]);
    expect(h.manifests()).toEqual(['manifest:alpha', 'manifest:beta']);
  });
});

test('the trust check reuses a listing it handed out, and lists for any other', async () => {
  await withCountedPlugins(['alpha'], async h => {
    const workspaceRoot = h.workspaceRoot;
    const listed = await h.api.listInstalledAgentPluginsWithState({ workspaceRoot });
    const query = { workspaceId, filename: 'plugin.json', contribution: 'things', requireActive: true };
    h.clear();
    const expected = await h.api.findTrustedPluginPackages(query);
    const listedAgain = h.directoriesOf('alpha');
    expect(listedAgain).toBeGreaterThan(0);

    h.clear();
    expect(await h.api.findTrustedPluginPackages(query, { listed })).toEqual(expected);
    expect(h.directoriesOf('alpha')).toBe(0);

    await h.api.findTrustedPluginPackages(query, { listed: [...listed] });
    expect(h.directoriesOf('alpha')).toBe(listedAgain);
  });
});

test('the revision follows installed skills in the folders it is given', async () => {
  await withCountedPlugins(['alpha'], async h => {
    const workspaceRoot = h.workspaceRoot;
    const root = path.join(path.dirname(workspaceRoot), 'skills');
    const read = () => h.api.readAgentPluginsRevision({ workspaceRoot }, { skillRoots: [root] });
    const none = await read();

    await fs.mkdir(path.join(root, 'notes'), { recursive: true });
    await fs.writeFile(path.join(root, 'notes', 'state.json'), '{"enabled":true}');
    const installed = await read();
    expect(installed).not.toBe(none);
    expect(await read()).toBe(installed);

    // Edited by hand, in place.
    await fs.writeFile(path.join(root, 'notes', 'state.json'), '{"enabled":false}');
    const switched = await read();
    expect(switched).not.toBe(installed);

    await forceRemove(path.join(root, 'notes'));
    expect(await read()).toBe(none);
  });
});
