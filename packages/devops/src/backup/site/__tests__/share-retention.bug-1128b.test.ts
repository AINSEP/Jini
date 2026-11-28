import { expect, it } from 'vitest';
import type { SiteShareRecord } from '../share-registry.js';
import { createShareMutex, createShareRetention } from '../share-retention.js';

it('BUG Q-JB01-29: a busy ZIP does not starve another expired share across bounded sweeps', async () => {
  const now = Date.parse('2026-02-01T00:00:00Z');
  const makeRow = (shareId: string, createdAt: string): SiteShareRecord => ({
    shareId, createdAt, status: 'active', expiresAt: '2026-01-20T00:00:00Z', token: shareId,
    site: 'site', file: `${shareId}.zip`, bytes: 10, sha256: 'hash', url: null, revokedAt: null,
    storage: { provider: 'own', key: shareId },
  });
  const busy = makeRow('busy', '2026-01-02T00:00:00Z');
  const ready = makeRow('ready', '2026-01-01T00:00:00Z');
  const rows = new Map([[busy.shareId, busy], [ready.shareId, ready]]);
  const zips = new Set(['busy.zip', 'ready.zip']);
  const retention = createShareRetention({
    registry: {
      list: async () => [...rows.values()],
      get: async ({ shareId }) => rows.get(shareId) ?? null,
      artifactPath: ({ shareId }) => `${shareId}.zip`,
      markExpired: async ({ shareId, expiresAt }) => {
        const row = rows.get(shareId);
        if (!row || row.expiresAt !== expiresAt) throw new Error('Unexpected expiry write');
        rows.set(shareId, { ...row, status: 'expired' });
      },
    },
    fs: {
      stat: async file => {
        if (!zips.has(file)) throw Object.assign(new Error('Missing ZIP'), { code: 'ENOENT' });
        return { size: 10 };
      },
      unlink: async file => {
        if (file === 'busy.zip') throw Object.assign(new Error('Busy ZIP'), { code: 'EBUSY' });
        if (!zips.delete(file)) throw new Error(`Unexpected deletion: ${file}`);
      },
    },
    shareMutex: createShareMutex({}), clock: { now: () => now },
    reportError: ({ error }) => { throw error; }, signal: new AbortController().signal,
    isOwnShareFolder: ({ storage }) => storage.provider === 'own',
  }, { limit: 1 });

  await retention.sweep({ now });
  await retention.sweep({ now: now + 60_000 });

  expect([...zips]).toEqual(['busy.zip']);
  expect(rows.get('ready')?.status).toBe('expired');
});
