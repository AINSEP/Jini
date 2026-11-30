import { expect, it } from 'vitest';
import { InMemoryPublishContentBaselineRepo, type PublishContentBaselineRecord } from '../baseline-repo.js';

it('isolates each dimension of the baseline key and replaces only the exact same identity', async () => {
  const repo = new InMemoryPublishContentBaselineRepo();
  const key = { workspaceId: 'west', peerPrincipalId: 'peer-a', entityType: 'page', entityId: 'p-4' };
  const first: PublishContentBaselineRecord = { ...key, hashAtLastSync: 'hash-old', hashVersion: 1,
    syncedAt: '2026-01-02T00:00:00Z', runId: 'run-old' };
  expect(await repo.findOne(key)).toBeNull();
  await repo.upsert({ record: first });
  for (const different of [{ workspaceId: 'east' }, { peerPrincipalId: 'peer-b' }, { entityType: 'post' }, { entityId: 'p-5' }]) {
    expect(await repo.findOne({ ...key, ...different })).toBeNull();
  }
  const next = { ...first, hashAtLastSync: 'hash-new', runId: 'run-new' };
  await repo.upsert({ record: next });
  next.hashAtLastSync = 'mutated-caller-copy';
  const read = await repo.findOne(key);
  expect(read).toEqual({ ...first, hashAtLastSync: 'hash-new', runId: 'run-new' });
  Object.assign(read ?? {}, { hashAtLastSync: 'mutated-reader-copy' });
  expect(await repo.findOne(key)).toEqual({ ...first, hashAtLastSync: 'hash-new', runId: 'run-new' });
});

it('compares baseline snapshots rather than completion timestamps', async () => {
  const repo = new InMemoryPublishContentBaselineRepo();
  const first: PublishContentBaselineRecord = { workspaceId: 'w', peerPrincipalId: 'p', entityType: 'note', entityId: 'n',
    hashAtLastSync: 'first', hashVersion: 1, syncedAt: 't0', runId: 'first-run' };
  await repo.upsert({ record: first, expected: null });
  const newer = { ...first, hashAtLastSync: 'newer', runId: 'newer-run' };
  await repo.upsert({ record: newer, expected: first });
  const delayed = { ...first, syncedAt: 't9', runId: 'delayed-run' };
  await repo.upsert({ record: delayed, expected: null });
  await repo.upsert({ record: delayed, expected: first });
  expect(await repo.findOne(first)).toStrictEqual(newer);
  await repo.upsert({ record: { ...first, entityId: 'missing' }, expected: first });
  expect(await repo.findOne({ ...first, entityId: 'missing' })).toBeNull();
});
