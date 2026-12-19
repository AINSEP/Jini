import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { AesGcmSecretSealer, FixedSiteKeyKeyring } from '@jini-ai/platform/secrets';
import type { UUID } from '@jini-ai/core/primitives';
import { createSqlDeviceAuthorizationStore, deviceAad } from '../sql/index.js';
import { AUTHORIZATION } from './sign-in-service-harness.js';

const table = 'oauth_device_authorizations';
const workspaceId = 'first' as UUID;
const otherWorkspace = 'second' as UUID;
const now = Date.parse('2026-01-01T01:00:00Z');
const keyring = new FixedSiteKeyKeyring({ hex: 'a'.repeat(64), hkdfSalt: 'test' }, { keyId: 'one' });
const sealer = new AesGcmSecretSealer({ keyring });
let source: Database.Database;

beforeEach(() => {
  source = new Database(':memory:');
  source.exec(`CREATE TABLE ${table} (
    workspace_id text NOT NULL, server_id text NOT NULL, sealed_key_id text NOT NULL,
    sealed_ciphertext text NOT NULL, sealed_nonce text NOT NULL, sealed_alg text NOT NULL,
    user_code text NOT NULL, verification_uri text NOT NULL, verification_uri_complete text,
    expires_at text NOT NULL, interval_seconds integer NOT NULL, created_at text NOT NULL,
    PRIMARY KEY (workspace_id, server_id))`);
});
afterEach(() => { source.close(); });

function open(workspace: UUID) {
  return createSqlDeviceAuthorizationStore({
    kernel: sqliteKernel({ source }),
    clock: { nowMs: () => now },
    workspaceId: workspace,
    keyring,
    sealer,
  });
}

it('persists across store instances and replaces only the matching workspace and server', async () => {
  const first = open(workspaceId);
  const second = open(otherWorkspace);
  await first.put('server', AUTHORIZATION);
  expect(await open(workspaceId).get('server')).toEqual(AUTHORIZATION);
  expect(await second.get('server')).toBeUndefined();
  await second.put('server', AUTHORIZATION);
  await first.put('server', { ...AUTHORIZATION, deviceCode: 'replacement' });
  expect(await open(workspaceId).get('server')).toEqual({ ...AUTHORIZATION, deviceCode: 'replacement' });
  await first.delete('server');
  await first.delete('server');
  expect(await first.get('server')).toBeUndefined();
  expect(await second.get('server')).toEqual(AUTHORIZATION);
});

it('stores only the sealed code and rejects opening a record under a different owner', async () => {
  const store = open(workspaceId);
  await store.put('server', AUTHORIZATION);
  const row = source.prepare(`SELECT * FROM ${table}`).get();
  expect(JSON.stringify(row)).not.toContain(AUTHORIZATION.deviceCode);
  expect(row).toMatchObject({ sealed_key_id: 'one', created_at: new Date(now).toISOString() });
  expect(deviceAad({ workspaceId, serverId: 'server' })).toBe('first:server');
  source.exec(`UPDATE ${table} SET server_id = 'different'`);
  await expect(store.get('different')).rejects.toMatchObject({ code: 'SECRET_OPEN_FAILED' });
});

it('opens an existing row and preserves a null verification URL', async () => {
  const saved = { ...AUTHORIZATION, verificationUriComplete: null };
  const sealed = await sealer.seal({
    plaintext: saved.deviceCode, key: await keyring.activeKey({}), aad: 'first:legacy',
  });
  source.prepare(`INSERT INTO ${table} (
    workspace_id, server_id, sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg,
    user_code, verification_uri, verification_uri_complete, expires_at, interval_seconds, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    workspaceId, 'legacy', sealed.keyId, sealed.ciphertext, sealed.nonce, sealed.alg,
    saved.userCode, saved.verificationUri, null, saved.expiresAt, saved.intervalSeconds, new Date(now).toISOString(),
  );
  expect(await open(workspaceId).get('legacy')).toEqual(saved);
});
