import type { DatabaseSync } from 'node:sqlite';
import type { OAuthClient, OAuthTokenSet } from '@jini-ai/core/contracts/oauth';
import type { KeyringPort, SealedSecret, SecretSealerPort, VaultIdentity } from '@jini-ai/core/contracts/vault';
import { Validator } from '@cfworker/json-schema';

export interface McpOAuthCredentials {
  client: OAuthClient;
  tokenEndpoint: string;
  resource?: string | undefined;
  tokens: OAuthTokenSet;
}

type Binding = { binding: string };
type Save = Binding & { expectedRevision: number | null; credentials: McpOAuthCredentials; signal: AbortSignal };

export interface McpOAuthVault {
  configured(input: Binding): boolean;
  read(input: Binding): Promise<{ revision: number; credentials: McpOAuthCredentials } | undefined>;
  save(input: Save): Promise<void>;
  clear(input: Binding): void;
}

type VaultErrorCode =
  | 'OAUTH_VAULT_INVALID_INPUT' | 'OAUTH_VAULT_READ_FAILED' | 'OAUTH_VAULT_SEAL_FAILED'
  | 'OAUTH_VAULT_WRITE_FAILED' | 'OAUTH_VAULT_CONFLICT';

function vaultError(code: VaultErrorCode, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function assertSaveActive(signal: AbortSignal): void {
  // A caller-supplied abort reason can contain the credential being saved.
  if (signal.aborted) {
    throw Object.assign(new DOMException('Saving MCP OAuth credentials was cancelled.', 'AbortError'), {
      codeName: 'OAUTH_VAULT_CANCELLED',
    });
  }
}

const text = { type: 'string' } as const;
const nullableText = { type: ['string', 'null'] } satisfies ConstructorParameters<typeof Validator>[0];
const credentialsSchema = new Validator({
  type: 'object',
  required: ['client', 'tokenEndpoint', 'tokens'],
  properties: {
    client: {
      type: 'object',
      required: ['clientId', 'authMethod'],
      properties: { clientId: text, clientSecret: text, authMethod: { enum: ['none', 'client_secret_basic', 'client_secret_post'] } },
    },
    tokenEndpoint: text,
    resource: text,
    tokens: {
      type: 'object',
      required: ['accessToken', 'expiresAt', 'refreshToken', 'scopes', 'tokenType'],
      properties: { accessToken: text, expiresAt: nullableText, refreshToken: nullableText, scopes: { type: 'array', items: text }, tokenType: text },
    },
  },
}, '2020-12', true);
const sealedSchema = new Validator({
  type: 'object',
  required: ['keyId', 'alg', 'nonce', 'ciphertext'],
  properties: { keyId: text, alg: text, nonce: text, ciphertext: text },
}, '2020-12', true);

function parseEnvelope(value: unknown): SealedSecret {
  // Validate the descriptor before giving its contents to a host keyring or sealer.
  if (!sealedSchema.validate(value).valid) throw new Error('Invalid sealed OAuth envelope.');
  return value as SealedSecret;
}

function validExpiry(expiry: string | null): boolean {
  // The legacy store accepts both minute- and second-precision timestamps with an explicit offset.
  if (expiry === null) return true;
  const secondsIncluded = expiry.replace(/(T[0-9]{2}:[0-9]{2})(Z|[+-][0-9]{2}:[0-9]{2})$/u, '$1:00$2');
  return expirySchema.validate(secondsIncluded).valid;
}

const expirySchema = new Validator({ type: 'string', format: 'date-time' }, '2020-12', true);

function parseCredentials(value: unknown): McpOAuthCredentials {
  // Project only the fields in the legacy payload. Extra properties never reach callers or writes.
  if (!credentialsSchema.validate(value).valid) throw vaultError('OAUTH_VAULT_INVALID_INPUT', 'Invalid MCP OAuth credentials.');
  const { client, tokens, tokenEndpoint, resource } = value as McpOAuthCredentials;
  const validResource = resource === undefined || URL.canParse(resource);
  // Runtime-valid OAuth URLs and a usable timestamp are required before returning credentials.
  if (!URL.canParse(tokenEndpoint) || !validResource || !validExpiry(tokens.expiresAt)) throw vaultError('OAUTH_VAULT_INVALID_INPUT', 'Invalid MCP OAuth credentials.');
  const { clientId, authMethod, clientSecret } = client;
  const { accessToken, expiresAt, refreshToken, scopes, tokenType } = tokens;
  return {
    client: { clientId, authMethod, ...(clientSecret === undefined ? {} : { clientSecret }) },
    tokenEndpoint,
    ...(resource === undefined ? {} : { resource }),
    tokens: { accessToken, expiresAt, refreshToken, scopes, tokenType },
  };
}

function tableName(table: string): string {
  // Table names cannot be bound as parameters. Only accept one unqualified SQLite identifier.
  if (!/^[a-z_][a-z0-9_]*$/iu.test(table)) throw Object.assign(new TypeError('Invalid OAuth vault table name.'), { code: 'OAUTH_VAULT_INVALID_INPUT' });
  return '"' + table + '"';
}

/** Attach to an existing host table without rewriting rows or changing their associated data. */
export function createSqliteMcpOAuthVault(options: {
  db: Pick<DatabaseSync, 'prepare'>;
  table: string;
  workspaceId: string;
  ownerKey: string;
  buildAad(identity: VaultIdentity): string;
  keyring: Pick<KeyringPort, 'activeKey'>;
  sealer: SecretSealerPort;
}): McpOAuthVault {
  const { db, workspaceId, ownerKey, buildAad, keyring, sealer } = options;
  const table = tableName(options.table);
  const exists = db.prepare('SELECT 1 FROM ' + table + ' WHERE binding = ?');
  const select = db.prepare('SELECT envelope, revision FROM ' + table + ' WHERE binding = ?');
  const create = db.prepare('INSERT INTO ' + table + ' (binding, envelope, revision) VALUES (?, ?, 1) ON CONFLICT(binding) DO NOTHING');
  const update = db.prepare('UPDATE ' + table + ' SET envelope = ?, revision = revision + 1 WHERE binding = ? AND revision = ?');
  const remove = db.prepare('DELETE FROM ' + table + ' WHERE binding = ?');
  const aad = (binding: string) => buildAad({ workspaceId, ownerKey, kind: 'mcp-auth', principalId: null, id: binding, binding });

  return {
    configured: ({ binding }) => exists.get(binding) !== undefined,
    async read({ binding }) {
      const row = select.get(binding) as { revision: number; envelope: string } | undefined;
      // An absent row is the only condition that represents an unconfigured binding.
      if (row === undefined) return undefined;
      try {
        const sealed = parseEnvelope(JSON.parse(row.envelope));
        const plaintext = await sealer.open({ sealed }, { aad: aad(binding) });
        return { revision: row.revision, credentials: parseCredentials(JSON.parse(plaintext)) };
      } catch {
        // Both parsers and host sealers can attach sensitive input to errors.
        throw vaultError('OAUTH_VAULT_READ_FAILED', 'Stored MCP OAuth credentials could not be read.');
      }
    },
    async save({ binding, credentials, expectedRevision, signal }) {
      assertSaveActive(signal);
      const plaintext = JSON.stringify(parseCredentials(credentials));
      let envelope: string;
      try {
        const context = { aad: aad(binding) };
        const key = await keyring.activeKey({});
        const sealed = await sealer.seal({ plaintext, key, ...context });
        // Verify the envelope before making a durable update to the binding.
        if (await sealer.open({ sealed }, context) !== plaintext) throw new Error('OAuth envelope round trip failed.');
        envelope = JSON.stringify(sealed);
      } catch {
        // The keyring, sealer and AAD provider may attach sensitive inputs to failures.
        throw vaultError('OAUTH_VAULT_SEAL_FAILED', 'OAuth credentials could not be verified.');
      }
      assertSaveActive(signal);
      let changes: number;
      try {
        // Keep first-write and existing-write CAS distinct so a stale writer cannot recreate a row.
        const result = expectedRevision === null ? create.run(binding, envelope) : update.run(envelope, binding, expectedRevision);
        changes = Number(result.changes);
      } catch {
        // Host triggers and drivers control the database error text.
        throw vaultError('OAUTH_VAULT_WRITE_FAILED', 'MCP OAuth credentials could not be saved.');
      }
      // Both statements report zero rows when the caller's expected revision has changed.
      if (changes !== 1) throw vaultError('OAUTH_VAULT_CONFLICT', 'OAuth credentials changed during the operation.');
    },
    clear({ binding }) {
      remove.run(binding);
    },
  };
}
