import { createHash } from 'node:crypto';
import type { SecretsVaultService } from '@jini-ai/core/contracts/site/secrets-credential-sets';
import { z } from 'zod';

export type AppStorage = {
  vault: Pick<SecretsVaultService, 'get' | 'put'>;
  workspaceId: string;
  principalId: string | null;
};

export const permissions = z.object({ tools: z.boolean(), askAI: z.boolean() });
export type Permissions = z.infer<typeof permissions>;
const credential = permissions.extend({ key: z.string().regex(/^[0-9a-f]{64}$/) });
type Credential = z.infer<typeof credential>;

export function pairStore(appId: string, { vault, workspaceId, principalId }: AppStorage) {
  function identity(peer: string) {
    const hash = createHash('sha256').update(JSON.stringify([workspaceId, principalId, appId, peer])).digest('hex');
    return { workspaceId, principalId, id: 'app-link-' + hash, kind: 'mcp-auth' as const,
      ownerKey: 'app-link:' + appId, binding: peer };
  }

  async function load(peer: string) {
    try {
      const row = await vault.get(identity(peer));
      const grant = row?.payload ? credential.parse(row.payload) : null;
      return { revision: row?.summary.revision ?? null, grant };
    } catch { throw new Error('Cannot read app link'); }
  }

  async function save(peer: string, expectedRevision: number | null, payload: Credential | null) {
    try {
      await vault.put({ ...identity(peer), expectedRevision, label: 'App link ' + peer, provider: null, meta: {}, payload });
    } catch { throw new Error('Cannot save app link'); }
  }
  return { load, save };
}
export type PairStore = ReturnType<typeof pairStore>;
