import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryKeyring } from '@jini-ai/platform/secrets/testing';
import { InMemoryVaultRepo, SecretsVaultService, createVaultMetaParsers } from '@jini-ai/platform/secrets/credential-sets';
import { setupAppLink, type AppLinkOptions } from './index.js';
import { registry } from './records.js';
import { client } from './http.js';
import { pairStore } from './vault.js';

function options(id: string, directory: string): AppLinkOptions {
  const keyring = new InMemoryKeyring({ hkdfSalt: 'tests' });
  const vault = new SecretsVaultService({
    keyring, repo: new InMemoryVaultRepo({}), sealer: new AesGcmSecretSealer({ keyring }),
    metaParsers: createVaultMetaParsers({}), authorize: async () => {},
    now: () => new Date().toISOString(), newId: () => randomUUID(),
  });
  return {
    app: { id, name: id, icon: '', open: id + ':' }, directory, daemon: { createServer },
    storage: { workspaceId: 'workspace', principalId: null, vault },
    askHuman: vi.fn(async () => ({ confirmed: true, choice: 'both' } as const)), onRecordIssue: vi.fn(),
  };
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(config: AppLinkOptions) {
  const link = await setupAppLink(config);
  cleanups.push(link.close);
  return link;
}

function fixtures() {
  const dir = mkdtempSync(join(tmpdir(), 'apps-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { left: options('a', dir), right: options('b', dir) };
}

it('one answer pairs both sides, survives a new address and revokes both directions', async () => {
  const { left, right } = fixtures();
  const a = await start(left);
  const b = await start(right);
  const records = registry(left.directory, left.app, vi.fn());
  expect(await a.connect('b')).toEqual({ tools: true, askAI: true });
  expect(right.askHuman).toHaveBeenCalledTimes(1);
  expect(left.askHuman).not.toHaveBeenCalled();
  expect(await b.connected('a')).toBe(true);
  const key = (await pairStore('a', left.storage).load('b')).grant!.key;
  expect(readFileSync(join(left.directory, 'b.json'), 'utf8')).not.toContain(key);
  const wire = client(records, 'a');
  await expect(wire.post('b', '/status', {}, '0'.repeat(64))).rejects.toThrow('denied');
  const first = records.get('b')?.port;
  await b.close();
  await expect(a.connected('b')).rejects.toThrow('closed');
  const next = await start(right);
  expect(records.get('b')?.port).not.toBe(first);
  expect(await a.connected('b')).toBe(true);
  await next.off('a');
  expect(await a.connected('b')).toBe(false);
  await expect(wire.post('b', '/status', {}, key)).rejects.toThrow('denied');
  await a.connect('b');
  await a.off('b');
  expect(await next.connected('a')).toBe(false);
});

it('refusal leaves both stores empty', async () => {
  const { left, right } = fixtures();
  right.askHuman = async () => ({ confirmed: false, reason: 'declined' });
  const a = await start(left);
  const b = await start(right);
  expect(await a.connect('b')).toBeNull();
  expect(await b.connected('a')).toBe(false);
  expect(await a.connected('b')).toBe(false);
});

it('rejects gated tools and checks the live MCP descriptor on a fresh connection', async () => {
  const { left, right } = fixtures();
  const tool = { id: 'lookup', description: 'Look up', inputSchema: { type: 'object' },
    requiresConfirmation: true, call: vi.fn(async () => 'answer') };
  right.tools = [tool];
  await expect(start(right)).rejects.toThrow('approval: lookup');
  tool.requiresConfirmation = false;
  const a = await start(left);
  const b = await start(right);
  const session = a.mcp('b');
  await expect(session.listTools()).rejects.toThrow('off');
  await a.connect('b');
  expect(await session.listTools()).toMatchObject([{ name: 'lookup' }]);
  const call = () => session.callTool({ name: 'lookup', arguments: {} });
  expect(await call()).toMatchObject({ content: [{ text: 'answer' }] });
  await b.close();
  await expect(call()).rejects.toThrow('closed');
  tool.description = 'Changed';
  await start(right);
  await expect(call()).rejects.toThrow('changed');
  expect(tool.call).toHaveBeenCalledTimes(1);
  await session.close({});
});
