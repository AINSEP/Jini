import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createAgentPluginLifecycle, parseAgentPluginManifest, providesBrowserDriver } from '../../index.js';
import { AGENT_PLUGINS_SCHEMA_URL } from '../../../manifest.js';
import { ports } from '../test-support.js';

it('recognizes the portable browser-driver capability independently of plugin name', () => {
  const driver = parseAgentPluginManifest({ value: {
    $schema: AGENT_PLUGINS_SCHEMA_URL, name: 'custom-automation', extensions: { jini: { provides: ['browser-driver'] } },
  } });
  const unrelated = parseAgentPluginManifest({ value: {
    $schema: AGENT_PLUGINS_SCHEMA_URL, name: 'browser-driver', extensions: { jini: { provides: ['other'] } },
  } });
  if (!driver.ok || !unrelated.ok) throw new Error('Expected valid manifests');
  expect(providesBrowserDriver({ plugin: driver.manifest })).toBe(true);
  expect(providesBrowserDriver({ plugin: unrelated.manifest })).toBe(false);
  expect(providesBrowserDriver({ plugin: {} })).toBe(false);
});

it('reads indexed binary resources with a byte cap and refuses unindexed and replaced files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-resource-'));
  try {
    const packageRoot = join(root, 'package');
    await mkdir(packageRoot);
    const manifestText = JSON.stringify({ $schema: AGENT_PLUGINS_SCHEMA_URL, name: 'sample', version: '1.0.0' });
    await writeFile(join(packageRoot, 'plugin.json'), manifestText);
    const binary = join(packageRoot, 'data.bin');
    await writeFile(binary, Uint8Array.of(0, 255, 17));
    const lifecycle = createAgentPluginLifecycle(ports);
    const manifest = await lifecycle.readPluginResource({ plugin: { packageRoot }, path: 'plugin.json', maxBytes: 256 });
    expect(new TextDecoder().decode(manifest)).toBe(manifestText);
    await expect(lifecycle.readPluginResource({ plugin: { packageRoot }, path: '../outside.bin', maxBytes: 3 }))
      .rejects.toThrow('package entry');
    const plugin = await lifecycle.indexInstalledRoot({ packageRoot, archiveDigest: 'test' });
    expect(Array.from(await lifecycle.readPluginResource({ plugin, path: 'data.bin', maxBytes: 3 }))).toEqual([0, 255, 17]);
    await expect(lifecycle.readPluginResource({ plugin, path: 'data.bin', maxBytes: 2 })).rejects.toThrow('exceeds');
    await expect(lifecycle.readPluginResource({ plugin, path: '../outside.bin', maxBytes: 3 })).rejects.toThrow('unavailable');
    await rm(binary);
    await symlink(join(packageRoot, 'plugin.json'), binary);
    await expect(lifecycle.readPluginResource({ plugin, path: 'data.bin', maxBytes: 100 })).rejects.toThrow('links are refused');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
