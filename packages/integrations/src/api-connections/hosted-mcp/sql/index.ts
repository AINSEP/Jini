import type { Kysely } from 'kysely';
import type { DeviceAuthorization } from '@jini-ai/core/contracts/oauth';
import type { DeviceAuthorizationStore } from '@jini-ai/core/contracts/site/api-connections-hosted-mcp';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { KeyringPort, SecretSealerPort } from '@jini-ai/core/contracts/vault';
import { nowIso, type Clock, type UUID } from '@jini-ai/core/primitives';
import { ownerKeyOf } from '../sign-in-flow.js';

export { ownerKeyOf as deviceAad };

interface DeviceAuthorizationRow {
  workspace_id: UUID;
  server_id: string;
  sealed_key_id: string;
  sealed_ciphertext: string;
  sealed_nonce: string;
  sealed_alg: string;
  user_code: DeviceAuthorization['userCode'];
  verification_uri: DeviceAuthorization['verificationUri'];
  verification_uri_complete: DeviceAuthorization['verificationUriComplete'];
  expires_at: DeviceAuthorization['expiresAt'];
  interval_seconds: DeviceAuthorization['intervalSeconds'];
  created_at: string;
}

export interface SqlDeviceAuthorizationStoreRequired {
  readonly kernel: Pick<StorageKernel<Kysely<unknown>>, 'run'>;
  readonly workspaceId: UUID;
  readonly clock: Clock;
  readonly sealer: SecretSealerPort;
  readonly keyring: Pick<KeyringPort, 'activeKey'>;
}

/** Uses a host-managed table with a unique (workspace_id, server_id) key. The polling
 * service retains responsibility for expiry, so existing records round-trip unchanged.
 */
export function createSqlDeviceAuthorizationStore(
  { kernel, workspaceId, clock, sealer, keyring }: SqlDeviceAuthorizationStoreRequired,
  { table = 'oauth_device_authorizations' }: { readonly table?: string } = {},
): DeviceAuthorizationStore {
  const run = <Result>(query: (db: Kysely<Record<string, DeviceAuthorizationRow>>) => Promise<Result>) =>
    kernel.run(db => query(db.withTables<Record<string, DeviceAuthorizationRow>>()));

  return {
    async put(serverId, authorization) {
      const sealed = await sealer.seal({
        plaintext: authorization.deviceCode,
        key: await keyring.activeKey({}),
        aad: ownerKeyOf({ workspaceId, serverId }),
      });
      const row: DeviceAuthorizationRow = {
        workspace_id: workspaceId,
        server_id: serverId,
        sealed_key_id: sealed.keyId,
        sealed_ciphertext: sealed.ciphertext,
        sealed_nonce: sealed.nonce,
        sealed_alg: sealed.alg,
        user_code: authorization.userCode,
        verification_uri: authorization.verificationUri,
        verification_uri_complete: authorization.verificationUriComplete,
        expires_at: authorization.expiresAt,
        interval_seconds: authorization.intervalSeconds,
        created_at: nowIso({ clock }),
      };
      await run(db => db.insertInto(table).values(row)
        .onConflict(conflict => conflict.columns(['workspace_id', 'server_id']).doUpdateSet(row))
        .execute());
    },

    async get(serverId) {
      const row = await run(db => db.selectFrom(table).selectAll()
        .where('workspace_id', '=', workspaceId).where('server_id', '=', serverId)
        .executeTakeFirst());
      // A missing record has no secret to open, including after an idempotent delete.
      if (!row) return undefined;
      const deviceCode = await sealer.open({
        sealed: {
          keyId: row.sealed_key_id,
          ciphertext: row.sealed_ciphertext,
          nonce: row.sealed_nonce,
          alg: row.sealed_alg,
        },
      }, { aad: ownerKeyOf({ workspaceId, serverId }) });
      return {
        deviceCode,
        userCode: row.user_code,
        verificationUri: row.verification_uri,
        verificationUriComplete: row.verification_uri_complete,
        expiresAt: row.expires_at,
        intervalSeconds: row.interval_seconds,
      };
    },

    async delete(serverId) {
      await run(db => db.deleteFrom(table)
        .where('workspace_id', '=', workspaceId).where('server_id', '=', serverId)
        .execute());
    },
  };
}
