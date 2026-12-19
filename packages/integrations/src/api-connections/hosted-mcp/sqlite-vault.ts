import type { DatabaseSync } from 'node:sqlite';
import type { OAuthClient, OAuthTokenSet } from '@jini-ai/core/contracts/oauth';
import type { KeyringPort, SecretSealerPort } from '@jini-ai/core/contracts/vault';
import { buildVaultAad } from '@jini-ai/platform/secrets/credential-sets';
import { z } from 'zod';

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

const clientSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string().optional(),
  authMethod: z.enum(['none', 'client_secret_basic', 'client_secret_post']),
});
const tokenSchema = z.object({
  accessToken: z.string(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  refreshToken: z.string().nullable(),
  scopes: z.array(z.string()),
  tokenType: z.string(),
});
const credentialsSchema = z.object({
  client: clientSchema,
  tokens: tokenSchema,
  tokenEndpoint: z.url(),
  resource: z.url().optional(),
});
const sealedSchema = z.object({ keyId: z.string(), alg: z.string(), nonce: z.string(), ciphertext: z.string() });

function parseCredentials(value: unknown): McpOAuthCredentials {
  const { client, ...credentials } = credentialsSchema.parse(value);
  const { clientSecret, ...publicClient } = client;
  // Omit a missing secret to honor the OAuthClient contract's optional field.
  return { ...credentials, client: clientSecret === undefined ? publicClient : { ...publicClient, clientSecret } };
}

function tableName(table: string): string {
  // Table names cannot be bound as parameters. Only accept one unqualified SQLite identifier.
  if (!/^[a-z_][a-z0-9_]*$/iu.test(table)) throw new TypeError('Invalid OAuth vault table name.');
  return '"' + table + '"';
}

/** Attach to an existing host table without rewriting rows or changing their associated data. */
export function createSqliteMcpOAuthVault(options: {
  db: Pick<DatabaseSync, 'prepare'>;
  table: string;
  workspaceId: string;
  ownerKey: string;
  keyring: Pick<KeyringPort, 'activeKey'>;
  sealer: SecretSealerPort;
}): McpOAuthVault {
  const { db, workspaceId, ownerKey, keyring, sealer } = options;
  const table = tableName(options.table);
  const exists = db.prepare('SELECT 1 FROM ' + table + ' WHERE binding = ?');
  const select = db.prepare('SELECT envelope, revision FROM ' + table + ' WHERE binding = ?');
  const create = db.prepare('INSERT INTO ' + table + ' (binding, envelope, revision) VALUES (?, ?, 1) ON CONFLICT(binding) DO NOTHING');
  const update = db.prepare('UPDATE ' + table + ' SET envelope = ?, revision = revision + 1 WHERE binding = ? AND revision = ?');
  const remove = db.prepare('DELETE FROM ' + table + ' WHERE binding = ?');
  const aad = (binding: string) => buildVaultAad({ workspaceId, ownerKey, kind: 'mcp-auth', principalId: null, id: binding, binding });

  return {
    configured: ({ binding }) => exists.get(binding) !== undefined,
    async read({ binding }) {
      const row = select.get(binding) as { revision: number; envelope: string } | undefined;
      // An absent row is the only condition that represents an unconfigured binding.
      if (row === undefined) return undefined;
      try {
        const sealed = sealedSchema.parse(JSON.parse(row.envelope));
        const plaintext = await sealer.open({ sealed }, { aad: aad(binding) });
        return { revision: row.revision, credentials: parseCredentials(JSON.parse(plaintext)) };
      } catch {
        // Both parsers and host sealers can attach sensitive input to errors.
        throw new Error('Stored MCP OAuth credentials could not be read.');
      }
    },
    async save({ binding, credentials, expectedRevision, signal }) {
      signal.throwIfAborted();
      const context = { aad: aad(binding) };
      const plaintext = JSON.stringify(parseCredentials(credentials));
      const key = await keyring.activeKey({});
      const sealed = await sealer.seal({ plaintext, key, ...context });
      // Verify the envelope before making a durable update to the binding.
      if (await sealer.open({ sealed }, context) !== plaintext) throw new Error('OAuth credentials could not be verified.');
      signal.throwIfAborted();
      const envelope = JSON.stringify(sealed);
      // Keep first-write and existing-write CAS distinct so a stale writer cannot recreate a row.
      const result = expectedRevision === null ? create.run(binding, envelope) : update.run(envelope, binding, expectedRevision);
      // Both statements report zero rows when the caller's expected revision has changed.
      if (Number(result.changes) !== 1) throw new Error('OAuth credentials changed during the operation.');
    },
    clear({ binding }) {
      remove.run(binding);
    },
  };
}
