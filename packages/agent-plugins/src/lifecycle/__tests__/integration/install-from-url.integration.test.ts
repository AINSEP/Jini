import { test, expect, vi } from 'vitest';
import { admitSignedPluginRelease } from '@jini-ai/registry';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createAgentPluginLifecycle, createAgentPluginLayout} from '../../index.js';
import { AgentPluginInstallError } from '../../../core/install-errors.js';
import { ports } from '../test-support.js';
import { forceRemove } from '../fixtures/force-remove.js';
import type { AgentPluginArchiveReaderPort } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

// Generalized URL pipeline assertions use injected transport/archive ports and actual disk I/O.
test('pinned URL install verifies the independent digest, TOFU is labelled, and bad pins never extract', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'plugin-url-install-'));
  const layout = createAgentPluginLayout({ root });
  const bytes = Buffer.from('archive-bytes');
  // An install iterates entries twice (a metadata-only limits pass, then extraction), so an
  // extraction is counted when the manifest's content is read, not when entries is called.
  let readerCalls = 0;
  let extractions = 0;
  const archiveReader: AgentPluginArchiveReaderPort = { async *entries() {
    readerCalls++;
    for (const [entryPath, text] of Object.entries({
      'plugin.json': JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'fixture' }),
      'skills/fixture/SKILL.md': '# Exact installed guidance\n',
    })) yield { kind: 'file', entryPath, declaredSize: Buffer.byteLength(text), openReadStream: async function* () {
      if (entryPath === 'plugin.json') extractions++;
      yield Buffer.from(text);
    } };
  } };
  const api = createAgentPluginLifecycle({ ...ports, layout, fetch: async () => new Response(bytes), outboundGuard: { assertAllowed: async () => {} } });
  const input = { url: 'https://example.com/package.zip', layout, workspaceId: 'workspace-a', archiveReader };
  try {
    await expect(api.installAgentPluginFromUrl({ ...input, integrity: { kind: 'pinned', sha256: '0'.repeat(64) } })).rejects.toBeInstanceOf(AgentPluginInstallError);
    expect(readerCalls).toBe(0);
    expect(await readdir(root)).toEqual([]);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const pinned = await api.installAgentPluginFromUrl({ ...input, integrity: { kind: 'pinned', sha256 } });
    expect(pinned.digestWasPinned).toBe(true);
    expect(await readFile(path.join(pinned.installed.packageRoot, 'skills/fixture/SKILL.md'), 'utf8')).toBe('# Exact installed guidance\n');
    const tofu = await api.installAgentPluginFromUrl({ ...input, integrity: { kind: 'trust-on-first-use' } });
    expect(tofu.digestWasPinned).toBe(false);
    expect(tofu.sha256).toBe(sha256);
    // Layout B identifies the plugin on each install, then reuses its published digest tree.
    expect(extractions).toBe(2);
    expect(readerCalls).toBe(4);
    expect(tofu.installed).toEqual(pinned.installed);
  } finally { await forceRemove(root); }
});


vi.mock('@jini-ai/registry', () => ({ admitSignedPluginRelease: vi.fn() }));

test('signed URL install requires admission before extraction and verifies the manifest before publishing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'signed-plugin-url-install-'));
  const layout = createAgentPluginLayout({ root });
  const bytes = Buffer.from('signed archive contents');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const publisherIdentity = 'https://example.test/publisher';
  const admission = vi.mocked(admitSignedPluginRelease);
  let version = '2.0.0';
  let readerCalls = 0;
  const archiveReader: AgentPluginArchiveReaderPort = { async *entries() {
    readerCalls++;
    const manifest = JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'fixture',
      version,
      extensions: { 'org.example.host': { id: 'publisher/fixture' } },
    });
    yield { kind: 'file', entryPath: 'plugin.json', declaredSize: Buffer.byteLength(manifest), openReadStream: async function* () {
      yield Buffer.from(manifest);
    } };
  } };
  const api = createAgentPluginLifecycle({ ...ports, layout, fetch: async () => new Response(bytes), outboundGuard: { assertAllowed: async () => {} } });
  const entry = { name: 'publisher/fixture', version: '1.0.0', source: 'https://example.test/package.zip', integrity: sha256 };
  const policy = { publisherIdentity, trustRoot: { caCertificates: [] }, minimumAgeMs: 500 };
  const input = {
    url: entry.source, layout, workspaceId: 'workspace-a', archiveReader,
    integrity: { kind: 'signed-release' as const, entry, policy },
  };
  try {
    admission.mockReturnValueOnce({ admitted: false, reason: 'publisher' });
    await expect(api.installAgentPluginFromUrl(input)).rejects.toMatchObject({
      code: 'SIGNED_RELEASE_REFUSED', message: 'Signed release admission failed (publisher).',
    });
    expect(admission.mock.calls[0]?.[0]).toMatchObject({ entry, policy, archive: new Uint8Array(bytes) });
    expect(readerCalls).toBe(0);

    admission.mockReturnValue({ admitted: true, sha256, publisherIdentity });
    await expect(api.installAgentPluginFromUrl(input)).rejects.toMatchObject({
      code: 'SIGNED_RELEASE_REFUSED', message: 'The package ID or version differs from the signed release.',
    });
    const workspaceRoot = layout.forWorkspace({ workspaceId: input.workspaceId }).root;
    expect(await api.listInstalledPlugins({ workspaceRoot })).toEqual([]);

    version = entry.version;
    expect(await api.installAgentPluginFromUrl(input)).toMatchObject({
      installed: { id: entry.name, version: entry.version, archiveDigest: sha256 },
      digestWasPinned: true, sha256, publisherIdentity,
    });
  } finally { await forceRemove(root); }
});
