import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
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

async function filePair() {
  const { left, right } = fixtures();
  const ranges: (string | undefined)[] = [];
  const progress: number[] = [];
  let disconnect: (() => void) | undefined;
  left.daemon = { createServer: listener => createServer((req, res) => {
    if (req.url?.startsWith('/files/')) {
      ranges.push(req.headers.range);
      if (ranges.length === 1) {
        const write = res.write.bind(res);
        disconnect = () => res.destroy();
        res.write = chunk => {
          write(chunk);
          res.write = () => false;
          return false;
        };
      }
    }
    listener(req, res);
  }) };
  left.files = { maxBytes: 1_000_000, onOffer: vi.fn(), onProgress: vi.fn() };
  right.files = { ...left.files, onProgress: (_, __, bytes) => {
    progress.push(bytes);
    if (bytes === 65536) disconnect?.();
  } };
  const a = await start(left);
  const b = await start(right);
  await a.connect('b');
  const path = join(left.directory, 'input');
  const target = join(left.directory, 'output');
  const data = Buffer.alloc(512000, 42);
  writeFileSync(path, data);
  const offer = () => a.offer('b', { name: 'sample.bin', type: 'application/octet-stream', path, expiresAt: Date.now() + 60000 });
  return { left, right, a, b, ranges, progress, path, target, data, offer };
}

it('resumes the actual broken stream and consumes the address once', async () => {
  const { right, b, ranges, progress, target, data, offer } = await filePair();
  const item = await offer();
  expect(right.files?.onOffer).toHaveBeenCalledWith('a', item);
  expect(JSON.stringify(item)).not.toContain(right.directory);
  await b.download('a', item, target);
  expect(ranges).toEqual([undefined, 'bytes=65536-']);
  expect(progress.at(-1)).toBe(data.length);
  expect(readFileSync(target).equals(data)).toBe(true);
  await expect(b.download('a', item, target + '2')).rejects.toThrow('unavailable');
});

it('rejects expired, oversized and mismatched files and removes the partial', async () => {
  const { left, b, target, offer } = await filePair();
  const item = await offer();
  await expect(b.download('a', { ...item, expiresAt: 1 }, target)).rejects.toThrow('expired');
  await expect(b.download('a', { ...item, size: 2000000 }, target)).rejects.toThrow('limit');
  await expect(b.download('a', { ...item, checksum: '0'.repeat(64) }, target)).rejects.toThrow('checksum');
  expect(readdirSync(left.directory).filter(name => name.endsWith('.part') || name === 'output')).toEqual([]);
});

it('checks expiry on the sender and refuses a different paired app', async () => {
  const { a, left, right, b, offer, target } = await filePair();
  const other = options('c', left.directory);
  other.files = left.files!;
  const c = await start(other);
  await c.connect('a');
  const item = await offer();
  await expect(c.download('a', item, target)).rejects.toThrow('unavailable');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(item.expiresAt + 1);
  try {
    await expect(b.download('a', { ...item, expiresAt: item.expiresAt + 1000 }, target)).rejects.toThrow('unavailable');
  } finally { clock.mockRestore(); }
  expect(await a.connected(right.app.id)).toBe(true);
});

it('reuses the approval when the other side asks', async () => {
  const { left, right } = fixtures();
  const a = await start(left);
  const b = await start(right);
  await a.connect('b');
  expect(await b.connect('a')).toEqual({ tools: true, askAI: true });
  expect(left.askHuman).not.toHaveBeenCalled();
});

it('notices revocation while the other app was closed', async () => {
  const { left, right } = fixtures();
  const a = await start(left);
  const b = await start(right);
  await a.connect('b');
  await b.close();
  await a.off('b');
  const rebooted = await start(right);
  expect(await rebooted.connected('a')).toBe(false);
});

it('projects both sides of the human wait and only the selected permissions', async () => {
  const { left, right } = fixtures();
  let accept!: () => void;
  right.askHuman = () => new Promise(resolve => {
    accept = () => resolve({ confirmed: true, choice: 'askAI' });
  });
  const a = await start(left);
  const b = await start(right);
  expect(await a.list()).toMatchObject([{ id: 'b', state: 'found' }]);
  const result = a.connect('b');
  await vi.waitFor(() => expect(accept).toBeTypeOf('function'));
  expect(await a.list()).toMatchObject([{ state: 'waiting' }]);
  expect(await b.list()).toMatchObject([{ state: 'waiting' }]);
  accept();
  const permissions = { tools: false, askAI: true };
  expect(await result).toEqual(permissions);
  expect(await b.list()).toEqual([{ ...left.app, state: 'connected', permissions }]);
  await expect(a.mcp('b').listTools()).rejects.toThrow('off');
  await b.close();
  expect(await a.list()).toMatchObject([{ state: 'closed', permissions }]);
  await a.off('b');
  expect(await a.list()).toMatchObject([{ state: 'off', permissions: null }]);
});
