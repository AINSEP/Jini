import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createAgentPluginLayout } from '../../layout.js';
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from '../../yauzl-archive-reader.js';
import { buildZipFixture } from '../fixtures/build-zip.js';
import { forceRemove } from '../fixtures/force-remove.js';
import { installAgentPlugin } from '../test-support.js';
import { AGENT_PLUGINS_SCHEMA_URL } from '../../../index.js';
import { installUploadedAgentPlugin } from '../../../site/install-upload.js';
import { uploadFixture } from '../../../site/__tests__/upload-test-support.js';

const yauzl = createRequire(import.meta.url)('yauzl') as YauzlPort;
const budget = {
  maxArchiveBytes: 512_000, maxEntries: 16, maxNameBytes: 128,
  maxManifestBytes: 256, maxEntryBytes: 4096, maxTotalEntryBytes: 8192,
};
const manifest = JSON.stringify({ $schema: AGENT_PLUGINS_SCHEMA_URL, name: 'operator-plugin', version: '1.0.0' });

function observedReader() {
  const handles: { isOpen: boolean }[] = [];
  const openedStreams: unknown[] = [];
  const observed: YauzlPort = {
    async fromBufferPromise(bytes, options) {
      const zip = await yauzl.fromBufferPromise(bytes, options) as Awaited<ReturnType<YauzlPort['fromBufferPromise']>> & { isOpen: boolean };
      handles.push(zip);
      const open = zip.openReadStreamPromise.bind(zip);
      zip.openReadStreamPromise = entry => { openedStreams.push(entry); return open(entry); };
      return zip;
    },
  };
  return { reader: createYauzlAgentPluginArchiveReader({ yauzl: observed }, budget), handles, openedStreams };
}

it('refuses an unsafe entry before returning a valid root manifest and bounds manifest expansion', async () => {
  const { reader, handles, openedStreams } = observedReader();
  const unsafe = await buildZipFixture({ entries: [
    { path: 'plugin.json', content: manifest },
    { path: 'link', content: 'target', mode: 0o120777 },
  ] });
  const host = uploadFixture();
  const options = { ...host.options, archiveAdmission: reader };
  const install = (archive: Uint8Array) => installUploadedAgentPlugin({
    ...host.input, archive, expectedSha256: createHash('sha256').update(archive).digest('hex'),
  }, options);
  await expect(install(unsafe)).rejects.toMatchObject({ code: 'unsafe-entry' });
  const large = await buildZipFixture({ entries: [{ path: 'plugin.json', content: `"${'x'.repeat(256)}"` }] });
  await expect(install(large)).rejects.toMatchObject({ code: 'limit-exceeded' });
  expect(host.publish).not.toHaveBeenCalled();
  expect(host.installed()).toEqual([]);
  expect(handles.map(handle => handle.isOpen)).toEqual([false, false]);
  expect(openedStreams).toEqual([]);

  const corrected = await buildZipFixture({ entries: [{ path: 'plugin.json', content: manifest }] });
  const admitted = await reader.open({ archive: corrected });
  expect(await admitted.readRootManifest()).toBe(manifest);
  admitted.close();
  await expect(admitted.readRootManifest()).rejects.toMatchObject({ code: 'invalid-archive' });
});

it('reuses the admitted bytes and index for installation after manifest preflight', async () => {
  const { reader } = observedReader();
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
    await forceRemove(cwd);
  }
});

it('preflights the preferred nested manifest without changing the uploaded entries', async () => {
  const { reader } = observedReader();
  const archive = await buildZipFixture({ entries: [
    { path: '.codex-plugin/plugin.json', content: '{"name":"secondary"}' },
    { path: '.claude-plugin/plugin.json', content: '{"name":"preferred"}' },
  ] });
  const admitted = await reader.open({ archive });
  try {
    expect(JSON.parse(await admitted.readRootManifest())).toMatchObject({ name: 'preferred', $schema: AGENT_PLUGINS_SCHEMA_URL });
    const source = admitted.installSource();
    const names = [];
    for await (const entry of source.archiveReader.entries({ archive: source.archive })) names.push(entry.entryPath);
    expect(names).toEqual(['.codex-plugin/plugin.json', '.claude-plugin/plugin.json']);
  } finally {
    admitted.close();
  }
});
