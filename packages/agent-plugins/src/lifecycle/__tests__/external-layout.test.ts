import { translatePackage } from "../external-layout.js";
import { planAgentPluginMcpFederation } from '../../connect/federate-mcp.js';
import { readAgentPluginArchiveIdentity } from '../archive-identity.js';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { forceRemove } from './fixtures/force-remove.js';
import { ports, installAgentPlugin, resolveAgentPluginLayout, readInstalledMcpServers, indexInstalledRoot } from './test-support.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await forceRemove(root); });

async function install(files: Record<string, string>) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'layout-'));
  roots.push(cwd);
  const archive = Buffer.from(JSON.stringify(files));
  return installAgentPlugin({
    archive, expectedSha256: createHash('sha256').update(archive).digest('hex'),
    layout: resolveAgentPluginLayout({ cwd }), workspaceId: 'test',
    archiveReader: { async *entries() {
      for (const [entryPath, body] of Object.entries(files)) {
        yield { entryPath, kind: 'file', executable: false, declaredSize: Buffer.byteLength(body),
          async *openReadStream() { yield Buffer.from(body); } };
      }
    } },
  });
}

const claude = '.claude-plugin/plugin.json';
const codex = '.codex-plugin/plugin.json';
const server = { type: 'http', url: 'https://example.org/mcp' };

it('prefers Claude, retains notices and resolves colliding skills across folders', async () => {
  const plugin = await install({
    [codex]: '{}',
    [claude]: JSON.stringify({ name: 'tiny', skills: ['./one', './two'], commands: ['./cmd'], hooks: {}, agents: './agents', mcpServers: './config.json' }),
    'one/same/SKILL.md': 'first', 'two/same/SKILL.md': 'second', LICENSE: 'terms', NOTICE: 'credits',
    'config.json': JSON.stringify({ mcpServers: { remote: server } }),
  });
  expect(plugin.skills.map(skill => skill.name)).toEqual(['same', 'same-2']);
  expect((await indexInstalledRoot(plugin.packageRoot, plugin.archiveDigest)).skills).toEqual(plugin.skills);
  for (const key of ['commands', 'hooks', 'agents']) expect(plugin.warnings?.join(' ')).toContain(key);
  expect(await readFile(path.join(plugin.packageRoot, 'NOTICE'), 'utf8')).toBe('credits');
  expect(await readFile(path.join(plugin.packageRoot, 'LICENSE'), 'utf8')).toBe('terms');
  expect(await readInstalledMcpServers(plugin.packageRoot)).toMatchObject({ remote: { type: 'streamable-http', authMode: 'oauth' } });
});

it('uses a public client ID and reports ignored secrets without revealing them', async () => {
  const oauth = { clientId: 'public', clientSecret: 'discard-me' };
  const plugin = await install({ [codex]: JSON.stringify({ name: 'tiny', mcpServers: { remote: { ...server, oauth } } }) });
  const servers = await readInstalledMcpServers(plugin.packageRoot);
  // Upload provisioning detects connections by this file before asking the lifecycle to read them.
  expect(plugin.files).toContain("mcp.json");
  expect(await readFile(path.join(plugin.packageRoot, "mcp.json"), "utf8")).not.toContain("discard-me");
  expect(servers.remote).toMatchObject({ oauthClientId: 'public', authMode: 'oauth' });
  const plan = planAgentPluginMcpFederation({ servers, classifyTrust: () => 'auto-admit',
    messages: { sseTransportUnsupported: () => 'sse', headersUnsupported: () => 'headers' } });
  expect(plan.toUpsert).toMatchObject([{ oauthClientId: 'public', authMode: 'oauth' }]);
  expect(plugin.warnings?.join(' ')).toMatch(/client secret/i);
  expect(JSON.stringify([servers, plugin])).not.toContain('discard-me');
});

it('keeps the root manifest authoritative', async () => {
  expect((await install({ 'plugin.json': '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"native"}', [claude]: '{}' })).pluginId).toBe('native');
});

it('rejects an outside reference', async () => {
  await expect(install({ [codex]: '{"name":"tiny","skills":"../elsewhere"}' })).rejects.toThrow(/path|outside|parent/i);
});

it('uses the Codex skills path and ignores executable components', async () => {
  const plugin = await install({
    [codex]: JSON.stringify({ name: 'tiny', skills: './docs/', hooks: './hooks.json' }),
    'docs/lesson/SKILL.md': 'lesson', 'hooks.json': 'not executable',
    '.mcp.json': JSON.stringify({ remote: server }),
  });
  expect(plugin.skills).toEqual([{ name: 'lesson', skillPath: 'docs/lesson/SKILL.md' }]);
  expect(await readInstalledMcpServers(plugin.packageRoot)).toMatchObject({ remote: { url: server.url } });
});

it('reads the selected identity before extraction regardless of entry order', async () => {
  const archive = Buffer.from('fixture');
  const required = { archive, expectedSha256: createHash('sha256').update(archive).digest('hex'),
    archiveReader: { async *entries() {
      for (const entryPath of [codex, claude]) {
        const bytes = Buffer.from(JSON.stringify({ name: entryPath === claude ? 'first' : 'second' }));
        yield { entryPath, kind: 'file' as const, declaredSize: bytes.length, executable: false,
          async *openReadStream() { yield bytes; } };
      }
    } } };
  expect(await readAgentPluginArchiveIdentity({ ports, required })).toMatchObject({ pluginId: 'first' });
});

it('keeps an unrelated root server file and selects the declared one', async () => {
  const plugin = await install({
    [claude]: JSON.stringify({ name: 'tiny', mcpServers: './remote.json' }),
    'mcp.json': '{}', 'remote.json': JSON.stringify({ mcpServers: { remote: server } }),
  });
  expect(await readFile(path.join(plugin.packageRoot, 'mcp.json'), 'utf8')).toBe('{}');
  expect(await readInstalledMcpServers(plugin.packageRoot)).toMatchObject({ remote: { url: server.url } });
});

it('checks the resolved location of a declared MCP file before reading', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'layout-'));
  roots.push(dir);
  const root = path.join(dir, 'plugin');
  await mkdir(path.join(root, '.codex-plugin'), { recursive: true });
  await writeFile(path.join(root, codex), JSON.stringify({ name: 'tiny', mcpServers: './linked/config.json' }));
  await symlink(dir, path.join(root, 'linked'), 'junction');
  await expect(translatePackage(ports, root, new Set([codex]))).rejects.toThrow(/outside the package root/);
});
