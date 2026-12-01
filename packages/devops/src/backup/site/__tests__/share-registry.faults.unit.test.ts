import fs from 'node:fs';
import * as promises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SiteShareRegistry, type SiteShareRecord } from '../share-registry.js';

const faults = vi.hoisted(() => ({ space: undefined as { bavail: number; bsize: number } | undefined }));
// Keep real files and reads. Only failing system calls and disk-space reports need a controlled seam.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile), unlink: vi.fn(actual.unlink),
    open: vi.fn(actual.open), readdir: vi.fn(actual.readdir),
    statfs: (...args: Parameters<typeof actual.statfs>) => faults.space ?? actual.statfs(...args),
  };
});

const dirs: string[] = [];
afterEach(async () => {
  faults.space = undefined;
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(promises.writeFile).mockReset().mockImplementation(actual.writeFile);
  vi.mocked(promises.unlink).mockReset().mockImplementation(actual.unlink);
  vi.mocked(promises.open).mockReset().mockImplementation(actual.open);
  vi.mocked(promises.readdir).mockReset().mockImplementation(actual.readdir);
  for (const directory of dirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function fixture(_required: Record<string, never>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'share-faults-'));
  dirs.push(directory);
  const registry = new SiteShareRegistry({ directory,
    host: { artifactSuffix: '.pkg.zip', shareFile: /^[a-z]+\.pkg\.zip$/, maxArchiveBytes: 16 },
  }, { now: () => 0 });
  const record: SiteShareRecord = { shareId: '00000000-0000-4000-8000-000000000001', token: 'ABCDEFGHIJKLMNOP',
    site: 'ws', file: 'site.pkg.zip', bytes: 1, sha256: 'hash', url: null, status: 'active',
    createdAt: '2026-11-30T00:00:00.000Z', revokedAt: null };
  return { registry, record };
}

it('refuses an invalid share id before deriving an artifact path', () => {
  const { registry } = fixture({});
  expect(() => registry.artifactPath({ shareId: '../outside' })).toThrowError(expect.objectContaining({
    name: 'SiteShareRefusal', code: 'INVALID_INPUT', message: 'Invalid shareId.',
  }));
  expect(fs.readdirSync(registry.directory)).toEqual([]);
});

it('propagates token-reservation write faults and can retry without a partial record', async () => {
  const { registry, record } = fixture({});
  const error = Object.assign(new Error('token storage unavailable'), { code: 'EACCES' });
  vi.mocked(promises.writeFile).mockRejectedValueOnce(error);
  await expect(registry.put({ record })).rejects.toBe(error);
  expect(await registry.get({ shareId: record.shareId })).toBeNull();
  expect(fs.readdirSync(registry.directory)).toEqual([]);
  await registry.put({ record });
  expect(await registry.findToken(record)).toEqual({ ...record, credentialWarnings: [], needsAcknowledgement: false });
});

it('reports a non-missing cleanup fault even when the atomic metadata rename committed', async () => {
  const { registry, record } = fixture({});
  const error = Object.assign(new Error('cleanup denied'), { code: 'EACCES' });
  vi.mocked(promises.unlink).mockRejectedValueOnce(error);
  await expect(registry.put({ record })).rejects.toBe(error);
  expect(await registry.get({ shareId: record.shareId })).toEqual({ ...record, credentialWarnings: [], needsAcknowledgement: false });
  expect(fs.readdirSync(registry.directory).sort()).toEqual([`${record.shareId}.json`, `${record.token}.token`].sort());
});

it('removes its temporary metadata when publication fails without deleting the conflicting destination', async () => {
  const { registry, record } = fixture({});
  const destination = path.join(registry.directory, `${record.shareId}.json`);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(destination, 'owned'), 'keep');
  await expect(registry.put({ record })).rejects.toMatchObject({ code: 'EISDIR' });
  expect(fs.readdirSync(registry.directory).sort()).toEqual([`${record.shareId}.json`, `${record.token}.token`].sort());
  expect(fs.readFileSync(path.join(destination, 'owned'), 'utf8')).toBe('keep');
  fs.rmSync(destination, { recursive: true });
  await registry.put({ record });
  expect(await registry.findToken(record)).toEqual({ ...record, credentialWarnings: [], needsAcknowledgement: false });
});

it('does not record expiry when creating the durable tombstone fails and allows retry', async () => {
  const { registry, record } = fixture({});
  await registry.put({ record });
  const error = Object.assign(new Error('expiry storage unavailable'), { code: 'EACCES' });
  vi.mocked(promises.open).mockRejectedValueOnce(error);
  const expiry = { shareId: record.shareId, expiresAt: '2026-11-30T01:00:00.000Z' };
  await expect(registry.markExpired(expiry)).rejects.toBe(error);
  expect((await registry.get({ shareId: record.shareId }))?.status).toBe('active');
  expect(fs.existsSync(path.join(registry.directory, `${record.shareId}.expired`))).toBe(false);
  await registry.markExpired(expiry);
  expect(fs.readFileSync(path.join(registry.directory, `${record.shareId}.expired`), 'utf8')).toBe(expiry.expiresAt);
  expect((await registry.get({ shareId: record.shareId }))?.status).toBe('expired');
});

it('propagates a catalog listing fault instead of disguising stored shares as an empty list', async () => {
  const { registry, record } = fixture({});
  await registry.put({ record });
  const error = Object.assign(new Error('catalog unavailable'), { code: 'EACCES' });
  vi.mocked(promises.readdir).mockRejectedValueOnce(error);
  await expect(registry.list({})).rejects.toBe(error);
  expect(await registry.list({})).toEqual([{ ...record, credentialWarnings: [], needsAcknowledgement: false }]);
});

it('keeps a share active when its revocation tombstone cannot be written and allows retry', async () => {
  const { registry, record } = fixture({});
  await registry.put({ record });
  const error = Object.assign(new Error('revocation unavailable'), { code: 'EACCES' });
  vi.mocked(promises.writeFile).mockRejectedValueOnce(error);
  await expect(registry.disable({ shareId: record.shareId, site: 'ws' })).rejects.toBe(error);
  expect(await registry.findToken(record)).toEqual({ ...record, credentialWarnings: [], needsAcknowledgement: false });
  const revoked = await registry.disable({ shareId: record.shareId, site: 'ws' });
  expect(revoked?.status).toBe('revoked');
  expect(await registry.get({ shareId: record.shareId })).toEqual(revoked);
  expect(await registry.findToken(record)).toBeNull();
});

it('requires the archive bytes plus exactly 16 MiB of free working space', async () => {
  const { registry, record } = fixture({});
  const bytes = Buffer.from([7]);
  faults.space = { bavail: 1, bsize: 16 * 1024 * 1024 };
  await expect(registry.writeArtifact({ shareId: record.shareId, bytes })).rejects.toMatchObject({
    code: 'INSUFFICIENT_STORAGE', message: 'Insufficient private storage for this ZIP and 16 MiB of working space.',
  });
  expect(fs.existsSync(registry.artifactPath(record))).toBe(false);
  faults.space = { bavail: 1, bsize: 16 * 1024 * 1024 + 1 };
  await registry.writeArtifact({ shareId: record.shareId, bytes });
  expect(await registry.readArtifact(record)).toEqual(Buffer.from([7]));
});
