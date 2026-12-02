import { expect, it, vi } from 'vitest';
import { createConnectorMetadata, type ConnectorMetadataKey, type ConnectorMetadataRecord } from '../connector-metadata.js';

const key = { scopeId: 'workspace', connectorId: 'fixture', admissionRevision: 'v1' };
function fixture() {
  const records = new Map<string, ConnectorMetadataRecord>();
  const store = { read: vi.fn(async ({ key }: { key: ConnectorMetadataKey }) => records.get(JSON.stringify(key)) ?? null),
    write: vi.fn(async ({ key, record }: { key: ConnectorMetadataKey; record: ConnectorMetadataRecord }) => { records.set(JSON.stringify(key), structuredClone(record)); }) };
  let granted = true;
  const refresh = vi.fn(async () => [{ id: 'read', readOnly: true }, { id: 'write', readOnly: false }]);
  const deps = { store, refresh, canRead: async () => granted, now: () => '2026-12-01T00:00:00Z',
    sanitize: ({ descriptor }: { descriptor: import('@jini-ai/core').ToolDescriptor }) => ({ id: descriptor.id, ...(descriptor.readOnly === undefined ? {} : { readOnly: descriptor.readOnly }) }) };
  return { deps, refresh, store, revoke: () => { granted = false; } };
}
it('persists verified descriptors, labels them stale after restart and isolates changed connector identity', async () => {
  const f = fixture();
  const cache = createConnectorMetadata(f.deps);
  await cache.refreshGrantedRead({ key, toolId: 'read', principalId: 'owner' });
  expect(await cache.describe({ key })).toMatchObject({ status: 'verified', verifiedAt: '2026-12-01T00:00:00Z' });
  const restarted = createConnectorMetadata(f.deps);
  expect(await restarted.describe({ key })).toMatchObject({ status: 'stale', tools: [
    { id: 'read', metadata: { connector: { id: 'fixture', status: 'stale' } } }, { id: 'write' }] });
  expect(await restarted.describe({ key: { ...key, admissionRevision: 'v2' } })).toEqual({ status: 'missing', tools: [], verifiedAt: null });
});
it('refreshes only a selected already-granted read and refuses revoked or write calls', async () => {
  const f = fixture();
  const cache = createConnectorMetadata(f.deps);
  await expect(cache.refreshGrantedRead({ key, toolId: 'write', principalId: 'owner' })).rejects.toThrow();
  f.revoke();
  f.refresh.mockClear();
  await expect(cache.refreshGrantedRead({ key, toolId: 'read', principalId: 'owner' })).rejects.toThrow();
  expect(f.refresh).not.toHaveBeenCalled();
});
it('does not publish a refresh if the read grant was revoked during discovery', async () => {
  const f = fixture();
  f.refresh.mockImplementation(async () => { f.revoke(); return [{ id: 'read', readOnly: true }]; });
  await expect(createConnectorMetadata(f.deps).refreshGrantedRead({ key, toolId: 'read', principalId: 'owner' })).rejects.toThrow();
  expect(f.store.write).not.toHaveBeenCalled();
});

it('keeps the last verified descriptors as stale after a refresh failure', async () => {
  const f = fixture();
  const cache = createConnectorMetadata(f.deps);
  await cache.refreshGrantedRead({ key, toolId: 'read', principalId: 'owner' });
  f.refresh.mockRejectedValueOnce(new Error('transport unavailable'));
  await expect(cache.refreshGrantedRead({ key, toolId: 'read', principalId: 'owner' })).rejects.toThrow();
  expect(await cache.describe({ key })).toMatchObject({ status: 'stale', tools: [{ id: 'read' }, { id: 'write' }] });
});
