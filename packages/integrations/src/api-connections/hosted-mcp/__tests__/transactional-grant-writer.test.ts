import { DatabaseSync } from 'node:sqlite';
import { createOAuthUrlGuard, isTokenDueForRefresh, refreshAccessToken } from '@jini-ai/oauth';
import type { OAuthFetch, OAuthTokenSet } from '@jini-ai/core/contracts/oauth';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { GrantKey, IssuanceV2 } from '../../issuance.js';
import { refreshSealedOAuthGrant, type SealedGrantRefreshDeps } from '../../shared-owner.js';
import { createHostedGrantFence } from '../oauth-row-writes.js';
import { createTransactionalHostedGrantWriter, type HostedGrantSnapshot, type HostedGrantTransactions } from '../transactional-grant-writer.js';

const key: GrantKey = { owner: 'owner', server: 'server', incarnation: 'first', grant: 'grant' };
const revision = { editVersion: 4, grantRevision: 0 };
const envelope = { alg: 'test', keyId: 'key', nonce: 'nonce', ciphertext: 'old' };
const sealed = { kind: 'sealed', revision, envelope, schema: 2, state: 'usable' } as const;
const replacement = { sealedOAuth: { ...envelope, ciphertext: 'new' }, schema: 2 } as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture({ excluded = true }: { excluded?: boolean } = {}) {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  db.exec('CREATE TABLE grants (key TEXT PRIMARY KEY, snapshot TEXT NOT NULL CHECK (json_valid(snapshot)))');
  const keyId = (k: GrantKey) => JSON.stringify([k.owner, k.server, k.incarnation, k.grant]);
  const readRow = db.prepare('SELECT snapshot FROM grants WHERE key = ?');
  const updateRow = db.prepare('UPDATE grants SET snapshot = ? WHERE key = ?');
  const initial: HostedGrantSnapshot = { grant: sealed, leaseUntilMs: null, epoch: 0, legacyWritesExcluded: excluded };
  db.prepare('INSERT INTO grants VALUES (?, ?)').run(keyId(key), JSON.stringify(initial));
  let nowMs = 1;
  function read(k = key): HostedGrantSnapshot | null {
    const row = readRow.get(keyId(k));
    return row ? JSON.parse(String(row.snapshot)) as HostedGrantSnapshot : null;
  }
  const transactions: HostedGrantTransactions = {
    async read(k) {
      const snapshot = read(k);
      if (snapshot === null) throw new Error('Missing grant.');
      return snapshot.grant;
    },
    async update(k, change) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const next = change(read(k), nowMs);
        const changed = next !== null && updateRow.run(JSON.stringify(next), keyId(k)).changes === 1;
        db.exec('COMMIT');
        return changed;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return {
    read,
    advance: (ms: number) => { nowMs += ms; },
    setExcluded: (legacyWritesExcluded: boolean) => transactions.update(key, current => current && { ...current, legacyWritesExcluded }),
    fence: () => createHostedGrantFence(createTransactionalHostedGrantWriter(transactions), () => {}),
  };
}

it('only acquires for the current incarnation with durable writer exclusion', async () => {
  const { read, fence, setExcluded } = fixture({ excluded: false });
  const writer = fence();
  const work = vi.fn(async () => false);
  await expect(writer.exclusive(key, work)).rejects.toThrow('lease is unavailable');
  await setExcluded(true);
  await expect(writer.exclusive({ ...key, incarnation: 'prior' }, work)).rejects.toThrow('lease is unavailable');
  expect(work).not.toHaveBeenCalled();
  expect(read()?.epoch).toBe(0);
  await expect(writer.exclusive(key, async epoch => epoch)).resolves.toBe(1);
  expect(read()).toEqual({ grant: sealed, leaseUntilMs: null, epoch: 1, legacyWritesExcluded: true });
});

it('compares the snapshot and live epoch inside the transaction across writers', async () => {
  const { read, fence } = fixture();
  const first = fence();
  const second = fence();
  await first.exclusive(key, async epoch => {
    await expect(second.exclusive(key, async () => null)).rejects.toThrow('lease is unavailable');
    expect(await second.replace(key, epoch + 1, sealed, replacement)).toBe(false);
    expect(await first.replace(key, epoch, sealed, replacement)).toBe(true);
    expect(await first.replace(key, epoch, sealed, replacement)).toBe(false);
  });
  expect(read()).toEqual({ epoch: 1, leaseUntilMs: null, legacyWritesExcluded: true, grant: {
    ...sealed, envelope: replacement.sealedOAuth, revision: { ...revision, grantRevision: 1 },
  } });
});

it('keeps a rotation marker when a writer expires and cannot release a later epoch', async () => {
  const { read, fence, advance } = fixture();
  const first = fence();
  const next = fence();
  const entered = deferred<number>();
  const finish = deferred<void>();
  const oldWork = first.exclusive(key, async epoch => {
    expect(await first.replace(key, epoch, sealed, { inFlight: true })).toBe(true);
    entered.resolve(epoch);
    await finish.promise;
  });
  const oldEpoch = await entered.promise;
  const pending = { ...sealed, state: 'in-flight', revision: { ...revision, grantRevision: 1 } } as const;
  advance(30_000);
  expect(await first.replace(key, oldEpoch, pending, replacement)).toBe(false);
  await next.exclusive(key, async epoch => {
    expect(epoch).toBe(oldEpoch + 1);
    finish.resolve();
    await oldWork;
    expect(read()?.leaseUntilMs).toBe(60_001);
    expect(await next.read(key)).toEqual(pending);
    expect(await next.replace(key, epoch, pending, replacement)).toBe(false);
  });
  expect(read()?.grant).toEqual(pending);
});

it('renews the active epoch and refuses later writes when exclusion is withdrawn', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { read, fence, advance, setExcluded } = fixture();
  const writer = fence();
  await writer.exclusive(key, async epoch => {
    advance(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read()?.leaseUntilMs).toBe(40_001);
    await setExcluded(false);
    expect(await writer.replace(key, epoch, sealed, replacement)).toBe(false);
    advance(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read()?.leaseUntilMs).toBe(40_001);
  });
  expect(read()?.grant).toEqual(sealed);
});

const issuance: IssuanceV2 = {
  key, schema: 2, issuer: 'https://issuing.example',
  client: { clientId: 'issued-client', authMethod: 'none' },
  registration: { kind: 'static', revision: 'issued-config' },
  tokenEndpoint: 'https://issuing.example/token', resource: null, scopes: ['read'],
};
const expiring: OAuthTokenSet = {
  accessToken: 'current', refreshToken: 'one-use', scopes: ['read'],
  tokenType: 'Bearer', expiresAt: '2026-04-01T00:00:00.000Z',
};
const clock = { nowMs: () => Date.parse('2026-04-01T00:00:00.000Z') };

function refreshFixture() {
  const db = fixture();
  let savedTokens = expiring;
  const guard = createOAuthUrlGuard({ assertAllowed({ url }) {
    expect(url.origin).toBe('https://issuing.example');
  } });
  const respond = vi.fn<() => Promise<Response>>(async () =>
    Response.json({ access_token: 'rotated-access', refresh_token: 'rotated-refresh', token_type: 'Bearer', expires_in: 3600 }));
  const fetchFn = vi.fn<OAuthFetch>(async ({ url }, init) => {
    expect(url).toBe(issuance.tokenEndpoint);
    const form = new URLSearchParams(String(init?.body));
    expect(form.get('refresh_token')).toBe(expiring.refreshToken);
    expect(form.get('client_id')).toBe(issuance.client.clientId);
    expect(form.has('resource')).toBe(false);
    expect(db.read()?.grant).toEqual({ ...sealed, state: 'in-flight', revision: { ...revision, grantRevision: 1 } });
    return respond();
  });
  const deps: SealedGrantRefreshDeps = {
    store: db.fence(),
    open: async () => ({ issuance, tokens: savedTokens }),
    isDue: tokens => isTokenDueForRefresh({ tokens, nowIso: new Date(clock.nowMs()).toISOString(), skewMs: 120_000 }),
    checkEgress: async context => { expect(context).toEqual(issuance); },
    redeem: ({ issuance: context, refreshToken }) => refreshAccessToken(
      { clock, guard, fetchFn, client: context.client, tokenEndpoint: context.tokenEndpoint, refreshToken },
      { scopes: context.scopes, ...(context.resource === null ? {} : { resource: context.resource }) },
    ),
    async reseal(_prior, tokens) {
      savedTokens = tokens;
      return replacement.sealedOAuth;
    },
  };
  return { ...db, deps, respond, fetchFn };
}

it('uses the real OAuth request path and returns only after the rotation is committed', async () => {
  const { deps, fetchFn, read } = refreshFixture();
  const rotated = await refreshSealedOAuthGrant(key, deps);
  expect(rotated).toMatchObject({ accessToken: 'rotated-access', refreshToken: 'rotated-refresh' });
  expect(read()?.grant).toEqual({ ...sealed, envelope: replacement.sealedOAuth, revision: { ...revision, grantRevision: 2 } });
  await expect(refreshSealedOAuthGrant(key, deps)).resolves.toEqual(rotated);
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('does not redeem if egress policy rejects the sealed token endpoint', async () => {
  const { deps, fetchFn, read } = refreshFixture();
  const denied = new Error('egress denied');
  deps.checkEgress = async () => { throw denied; };
  await expect(refreshSealedOAuthGrant(key, deps)).rejects.toBe(denied);
  expect(fetchFn).not.toHaveBeenCalled();
  expect(read()?.grant).toEqual(sealed);
});

it('leaves a durable marker when redemption has an unknown outcome and refuses another send', async () => {
  const { deps, fetchFn, respond, read, fence } = refreshFixture();
  respond.mockRejectedValueOnce(new Error('connection lost after sending'));
  await expect(refreshSealedOAuthGrant(key, deps)).rejects.toThrow();
  await expect(refreshSealedOAuthGrant(key, { ...deps, store: fence() })).rejects.toMatchObject({ code: 'reconnect-required' });
  expect(read()?.grant).toEqual({ ...sealed, state: 'in-flight', revision: { ...revision, grantRevision: 1 } });
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('does not return the redeemed access token if the epoch expires during redemption', async () => {
  const { deps, fetchFn, respond, read, advance } = refreshFixture();
  respond.mockImplementationOnce(async () => {
    advance(30_000);
    return Response.json({ access_token: 'resealed-access', refresh_token: 'resealed-refresh', token_type: 'Bearer' });
  });
  await expect(refreshSealedOAuthGrant(key, deps)).rejects.toMatchObject({ code: 'storage-conflict' });
  expect(read()?.grant).toEqual({ ...sealed, state: 'in-flight', revision: { ...revision, grantRevision: 1 } });
  expect(fetchFn).toHaveBeenCalledTimes(1);
});
