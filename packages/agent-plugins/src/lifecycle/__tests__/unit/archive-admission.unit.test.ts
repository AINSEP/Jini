import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createAgentPluginLayout } from '../../layout.js';
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from '../../yauzl-archive-reader.js';
import { buildZipFixture } from '../fixtures/build-zip.js';
import { installAgentPlugin } from '../test-support.js';

const yauzl = createRequire(import.meta.url)('yauzl') as YauzlPort;
const reader = createYauzlAgentPluginArchiveReader({ yauzl }, {
  maxArchiveBytes: 512_000, maxEntries: 16, maxNameBytes: 128,
  maxManifestBytes: 256, maxEntryBytes: 4096, maxTotalEntryBytes: 8192,
});
const manifest = '{"name":"operator-plugin","version":"1.0.0"}';

it('refuses an unsafe entry before returning a valid root manifest and bounds manifest expansion', async () => {
  const unsafe = await buildZipFixture({ entries: [
    { path: 'plugin.json', content: manifest },
    { path: 'link', content: 'target', mode: 0o120777 },
  ] });
  await expect(reader.open({ archive: unsafe })).rejects.toMatchObject({ code: 'unsafe-entry' });
  const large = await buildZipFixture({ entries: [{ path: 'plugin.json', content: `"${'x'.repeat(256)}"` }] });
  await expect(reader.open({ archive: large })).rejects.toMatchObject({ code: 'limit-exceeded' });

  const corrected = await buildZipFixture({ entries: [{ path: 'plugin.json', content: manifest }] });
  const admitted = await reader.open({ archive: corrected });
  expect(await admitted.readRootManifest()).toBe(manifest);
  admitted.close();
  await expect(admitted.readRootManifest()).rejects.toMatchObject({ code: 'invalid-archive' });
});

it('reuses the admitted bytes and index for installation after manifest preflight', async () => {
  const archive = await buildZipFixture({ entries: [{ path: 'plugin.json', content: manifest }] });
  const digest = createHash('sha256').update(archive).digest('hex');
  const admitted = await reader.open({ archive });
  const cwd = await mkdtemp(join(tmpdir(), 'agent-plugin-admission-'));
  try {
    archive.fill(0);
    expect(await admitted.readRootManifest()).toBe(manifest);
    const result = await installAgentPlugin({
      ...admitted.installSource(), expectedSha256: digest,
      layout: createAgentPluginLayout({ root: cwd }), workspaceId: '11111111-1111-4111-8111-111111111111',
    });
    expect(result.pluginId).toBe('operator-plugin');
    expect(await readFile(join(result.packageRoot, 'plugin.json'), 'utf8')).toBe(manifest);
  } finally {
    admitted.close();
    await rm(cwd, { recursive: true, force: true });
  }
});
