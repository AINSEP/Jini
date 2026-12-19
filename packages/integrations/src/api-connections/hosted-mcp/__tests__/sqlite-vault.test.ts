import { DatabaseSync } from 'node:sqlite';
import { AesGcmSecretSealer, FixedRootKeyKeyring } from '@jini-ai/platform/secrets';
import { buildVaultAad } from '@jini-ai/platform/secrets/credential-sets';
import { expect, it, onTestFinished } from 'vitest';
import { createSqliteMcpOAuthVault, type McpOAuthCredentials } from '../sqlite-vault.js';

const identity = { workspaceId: 'workspace', ownerKey: 'connection-owner' };
const binding = 'stdio:connector';
const keyring = new FixedRootKeyKeyring({ hex: '12'.repeat(32), hkdfSalt: 'test/vault/v1' });
const sealer = new AesGcmSecretSealer({ keyring });
const credentials = {
  client: { clientId: 'client', clientSecret: 'secret', authMethod: 'client_secret_post' },
  tokenEndpoint: 'https://issuer.example/token',
  resource: 'https://service.example/mcp',
  tokens: { accessToken: 'access', refreshToken: 'refresh', expiresAt: null, scopes: ['read'], tokenType: 'Bearer' },
} satisfies McpOAuthCredentials;

function fixture() {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  db.exec('CREATE TABLE credential_rows (binding TEXT PRIMARY KEY, envelope TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0)) STRICT');
  const options = { db, table: 'credential_rows', buildAad: buildVaultAad, keyring, sealer, ...identity };
  return { db, options, vault: createSqliteMcpOAuthVault(options) };
}

async function insertLegacy(db: DatabaseSync, plaintext = JSON.stringify(credentials)) {
  const aad = buildVaultAad({ ...identity, kind: 'mcp-auth', principalId: null, id: binding, binding });
  const envelope = JSON.stringify(await sealer.seal({ plaintext, key: await keyring.activeKey({}), aad }));
  db.prepare('INSERT INTO credential_rows VALUES (?, ?, 7)').run(binding, envelope);
  return envelope;
}

it('reads an existing encrypted row in place, including its original issuing context', async () => {
  const { db, vault } = fixture();
  const envelope = await insertLegacy(db);
  expect(vault.configured({ binding })).toBe(true);
  expect(await vault.read({ binding })).toEqual({ revision: 7, credentials });
  expect(db.prepare('SELECT * FROM credential_rows').get()).toEqual({ binding, envelope, revision: 7 });
});

it('refuses an encrypted row copied to a second binding or read with a different owner', async () => {
  const { db, options, vault } = fixture();
  const envelope = await insertLegacy(db);
  const other = 'stdio:other-connector';
  db.prepare('INSERT INTO credential_rows VALUES (?, ?, 7)').run(other, envelope);
  await expect(vault.read({ binding: other })).rejects.toThrow('Stored MCP OAuth credentials could not be read.');
  const otherOwner = createSqliteMcpOAuthVault({ ...options, ownerKey: 'another-owner' });
  await expect(otherOwner.read({ binding })).rejects.toThrow('Stored MCP OAuth credentials could not be read.');
});

it('refuses stale, cancelled and duplicate saves without changing the stored row', async () => {
  const { db, vault } = fixture();
  await insertLegacy(db);
  const signal = new AbortController().signal;
  const next = { ...credentials, tokens: { ...credentials.tokens, accessToken: 'rotated' } };
  await vault.save({ binding, credentials: next, expectedRevision: 7, signal });
  const saved = db.prepare('SELECT * FROM credential_rows').get();
  expect(saved?.envelope).not.toContain('rotated');
  await expect(vault.save({ binding, credentials, expectedRevision: 7, signal })).rejects.toThrow('changed during');
  await expect(vault.save({ binding, credentials, expectedRevision: null, signal })).rejects.toThrow('changed during');
  await expect(vault.save({ binding, credentials, expectedRevision: 8, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  expect(await vault.read({ binding })).toEqual({ revision: 8, credentials: next });
  expect(db.prepare('SELECT * FROM credential_rows').get()).toEqual(saved);
});

it('creates an absent row and clears an installed binding', async () => {
  const { vault } = fixture();
  const signal = new AbortController().signal;
  expect(vault.configured({ binding })).toBe(false);
  expect(await vault.read({ binding })).toBeUndefined();
  await vault.save({ binding, credentials, expectedRevision: null, signal });
  expect(await vault.read({ binding })).toEqual({ revision: 1, credentials });
  vault.clear({ binding });
  expect(vault.configured({ binding })).toBe(false);
  expect(await vault.read({ binding })).toBeUndefined();
});

it.each(['secret-invalid-json', '{"clientId":"secret-invalid-shape"}'])('redacts malformed decrypted credentials %#', async plaintext => {
  const { db, vault } = fixture();
  await insertLegacy(db, plaintext);
  const failure = await vault.read({ binding }).catch((error: unknown) => error);
  expect(failure).toEqual(new Error('Stored MCP OAuth credentials could not be read.'));
  expect(failure).not.toHaveProperty('cause');
  expect(String(failure)).not.toContain(plaintext);
});

it('rejects an unsafe table identifier without altering the host table', () => {
  const { db, options } = fixture();
  expect(() => createSqliteMcpOAuthVault({ ...options, table: 'credential_rows; DROP TABLE credential_rows' })).toThrow('Invalid OAuth vault table name.');
  expect(db.prepare('SELECT COUNT(*) AS count FROM credential_rows').get()).toEqual({ count: 0 });
});
