// Lifecycle cases moved from the CMS host's project-key disconnect tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, vi } from 'vitest';
import type { KeyAttachments } from '@jini-ai/core/contracts/site/project-key-attachments';
import { createNodeSharedOAuthDisconnect, type SharedOAuthDisconnectStorage } from '../shared-oauth-disconnect.js';
import { KEY, connectedRecord, seedRecord, tokens, unitDeps } from './fixtures/unit-deps.js';
import { memoryTokenStore } from './fixtures/harness.js';

const { inspectSharedOAuthDisconnect, disconnectSharedOAuth } = createNodeSharedOAuthDisconnect({
  ownerWorkspaceId: 'ws-1', copy: { changed: 'grants changed', revocationUnavailable: 'revocation unavailable' },
});

async function fixture(_required = {}, _optional = {}) {
  const tokenStore = memoryTokenStore();
  tokenStore.entries.set(KEY, tokens('private'));
  const deps = unitDeps({ tokens: tokenStore });
  let record = connectedRecord();
  await seedRecord(deps, record);
  let inTransaction = false;
  let sites = [{ siteId: 'a', siteName: 'A' }, { siteId: 'b', siteName: 'B' }];
  const attachments: KeyAttachments = {
    keysFor: vi.fn(), detach: vi.fn(), isAttached: vi.fn(), renameSite: vi.fn(),
    attach: async ({ siteId, siteName }) => { sites.push({ siteId, siteName }); },
    usersOf: async () => sites,
    removeKey: async () => { assert.equal(inTransaction, true); assert.equal(record.status, 'revocation-pending'); sites = []; },
  };
  const context = { identity: { pluginId: deps.descriptor.pluginId, connectionId: deps.descriptor.connectionId }, descriptor: deps.descriptor };
  const storage: SharedOAuthDisconnectStorage = { readContext: async () => context,
    records: { ...deps.records, compareAndSet: async input => {
      const applied = await deps.records.compareAndSet(input);
      if (applied) record = input.record;
      return applied;
    } }, tokensFor: () => tokenStore };
  const required = { storage, attachments, credentialId: KEY, clock: deps.clock,
    transaction: async <T>({ run }: { run: () => Promise<T> }) => { inTransaction = true; try { return await run(); } finally { inTransaction = false; } } };
  return { required, record: () => record, credentialPresent: () => tokenStore.entries.has(KEY), inTransaction: () => inTransaction };
}

test('global disconnect stops generation and removes A/B grants before provider; failed revoke stays retryable', async () => {
  const f = await fixture();
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  assert.deepEqual(report.sites, ['A', 'B']);
  let calls = 0;
  const result = await disconnectSharedOAuth({ ...f.required, expectedRevision: report.revision, expectedDigest: report.sourceDigest }, { revoke: async () => {
    calls++;
    assert.equal(f.inTransaction(), false);
    assert.equal(f.record().status, 'revocation-pending');
    assert.equal(f.record().generation, 2);
    assert.deepEqual(await f.required.attachments.usersOf({ keyId: f.required.credentialId }), []);
    throw new Error('provider-private-error');
  } });
  assert.equal(calls, 1);
  assert.equal(result.applied, true);
  assert.equal(result.remoteRevocation, 'pending');
  assert.equal(f.record().status, 'revocation-pending');
  assert.equal(f.credentialPresent(), true);
  assert.equal(JSON.stringify(result).includes('private'), false);
  const next = await inspectSharedOAuthDisconnect(f.required);
  const retried = await disconnectSharedOAuth({ ...f.required, expectedRevision: next.report.revision, expectedDigest: next.report.sourceDigest }, { revoke: async () => {} });
  assert.equal(retried.remoteRevocation, 'confirmed');
  assert.equal(f.record().generation, 2, 'retry does not recreate or advance a credential');
  assert.equal(f.record().status, 'disconnected');
  assert.equal(f.credentialPresent(), false);
});

test('a changed grant set after confirmation leaves every credential and grant untouched', async () => {
  const f = await fixture();
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  await f.required.attachments.attach({ siteId: 'c', siteName: 'C', keyId: f.required.credentialId });
  await assert.rejects(disconnectSharedOAuth({ ...f.required, expectedRevision: report.revision, expectedDigest: report.sourceDigest }), /changed/);
  assert.equal(f.record().status, 'connected');
  assert.equal(f.record().generation, 1);
  assert.equal((await f.required.attachments.usersOf({ keyId: f.required.credentialId })).length, 3);
});

test('without a provider hook local access stops and remote revocation remains explicitly pending', async () => {
  const f = await fixture();
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  const result = await disconnectSharedOAuth({ ...f.required, expectedRevision: report.revision, expectedDigest: report.sourceDigest });
  assert.equal(result.remoteRevocation, 'pending');
  assert.equal(f.record().status, 'revocation-pending');
  assert.equal(f.credentialPresent(), true);
});

test('Node binding preserves SHA-256 hex confirmations and report privacy', async () => {
  const f = await fixture();
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  const sites = await f.required.attachments.usersOf({ keyId: KEY });
  const expected = createHash('sha256').update(JSON.stringify({ credentialId: KEY, revision: report.revision, sites })).digest('hex');
  assert.equal(report.sourceDigest, expected);
  assert.equal(JSON.stringify(report).includes('private'), false);
});

test('the digest port is injected into both review and apply', async () => {
  const f = await fixture();
  const digest = vi.fn(({ text }: { text: string }, _optional = {}) => `review:${text}`);
  const bound = createNodeSharedOAuthDisconnect({ ownerWorkspaceId: 'ws-1',
    copy: { changed: 'grants changed', revocationUnavailable: 'revocation unavailable' } }, { digest });
  const { report } = await bound.inspectSharedOAuthDisconnect(f.required);
  const result = await bound.disconnectSharedOAuth({ ...f.required, expectedRevision: report.revision, expectedDigest: report.sourceDigest }, { revoke: async () => {} });
  assert.equal(result.remoteRevocation, 'confirmed');
  assert.equal(digest.mock.calls.length, 2);
  assert.equal(digest.mock.calls[0]![0].text, digest.mock.calls[1]![0].text);
});

test('wider factory inputs cannot override per-call storage during review or apply', async () => {
  const f = await fixture();
  const readContext = vi.fn(async () => null);
  const widerOwner = { ownerWorkspaceId: 'ws-1',
    copy: { changed: 'grants changed', revocationUnavailable: 'revocation unavailable' },
    storage: { ...f.required.storage, readContext } };
  const bound = createNodeSharedOAuthDisconnect(widerOwner);
  const { report } = await bound.inspectSharedOAuthDisconnect(f.required);
  assert.deepEqual(report.sites, ['A', 'B']);
  const result = await bound.disconnectSharedOAuth({ ...f.required,
    expectedRevision: report.revision, expectedDigest: report.sourceDigest }, { revoke: async () => {} });
  assert.equal(result.remoteRevocation, 'confirmed');
  assert.equal(readContext.mock.calls.length, 0);
});

test('wider factory inputs cannot replace the per-call confirmation digest', async () => {
  const f = await fixture();
  const { report } = await inspectSharedOAuthDisconnect(f.required);
  const widerOwner = { ownerWorkspaceId: 'ws-1',
    copy: { changed: 'grants changed', revocationUnavailable: 'revocation unavailable' },
    expectedDigest: report.sourceDigest };
  const bound = createNodeSharedOAuthDisconnect(widerOwner);
  await assert.rejects(bound.disconnectSharedOAuth({ ...f.required,
    expectedRevision: report.revision, expectedDigest: 'stale-confirmation' }), /changed/);
  assert.equal(f.record().status, 'connected');
  assert.equal(f.record().generation, 1);
  assert.equal(f.credentialPresent(), true);
  assert.equal((await f.required.attachments.usersOf({ keyId: KEY })).length, 2);
});
