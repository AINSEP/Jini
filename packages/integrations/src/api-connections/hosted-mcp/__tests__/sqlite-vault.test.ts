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
  expect(failure).toEqual(Object.assign(new Error('Stored MCP OAuth credentials could not be read.'), { code: 'OAUTH_VAULT_READ_FAILED' }));
  expect(failure).not.toHaveProperty('cause');
  expect(String(failure)).not.toContain(plaintext);
});

it('rejects an unsafe table identifier without altering the host table', () => {
  const { db, options } = fixture();
  expect(() => createSqliteMcpOAuthVault({ ...options, table: 'credential_rows; DROP TABLE credential_rows' })).toThrow('Invalid OAuth vault table name.');
  expect(db.prepare('SELECT COUNT(*) AS count FROM credential_rows').get()).toEqual({ count: 0 });
});

it('redacts sealer failures and caller abort reasons without storing credentials', async () => {
  const { options, vault } = fixture();
  const privateInput = 'fixture-private-oauth-value';
  const failing = createSqliteMcpOAuthVault({
    ...options,
    sealer: { open: (input, context) => sealer.open(input, context), seal: async () => { throw new Error(privateInput); } },
  });
  const signal = new AbortController().signal;
  const sealFailure = await failing.save({ binding, credentials, expectedRevision: null, signal }).catch((error: unknown) => error);
  expect(sealFailure).toMatchObject({ code: 'OAUTH_VAULT_SEAL_FAILED', message: 'OAuth credentials could not be verified.' });
  expect(sealFailure).not.toHaveProperty('cause');
  expect(String(sealFailure)).not.toContain(privateInput);
  const abort = AbortSignal.abort(new Error(privateInput));
  const abortFailure = await vault.save({ binding, credentials, expectedRevision: null, signal: abort }).catch((error: unknown) => error);
  expect(abortFailure).toMatchObject({ name: 'AbortError', codeName: 'OAUTH_VAULT_CANCELLED' });
  expect(String(abortFailure)).not.toContain(privateInput);
  expect(vault.configured({ binding })).toBe(false);
});

it('redacts driver errors from a rejected SQLite write', async () => {
  const { db, vault } = fixture();
  db.exec("CREATE TRIGGER deny_write BEFORE INSERT ON credential_rows BEGIN SELECT RAISE(ABORT, 'fixture-private-oauth-value'); END");
  const failure = await vault.save({ binding, credentials, expectedRevision: null, signal: new AbortController().signal })
    .catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: 'OAUTH_VAULT_WRITE_FAILED', message: 'MCP OAuth credentials could not be saved.' });
  expect(failure).not.toHaveProperty('cause');
  expect(String(failure)).not.toContain('fixture-private-oauth-value');
  expect(vault.configured({ binding })).toBe(false);
});
