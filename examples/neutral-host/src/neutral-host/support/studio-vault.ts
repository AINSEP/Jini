/**
 * The host's secret store, built from the real `SecretsVaultService` and AES-GCM sealer over the
 * in-memory repository, with every listing and envelope open counted from outside.
 */
import type { VaultKind, VaultMeta, VaultMetaParsers } from '@jini-ai/core/contracts/vault';
import { AesGcmSecretSealer, FixedSiteKeyKeyring } from '@jini-ai/platform/secrets';
import { InMemoryVaultRepo, SecretsVaultService } from '@jini-ai/platform/secrets/credential-sets';
import { byteLength, type CostCounters } from './counters.ts';

const KINDS: readonly VaultKind[] = ['site-assistant', 'personal-execution', 'media-provider', 'publish-peer', 'database-destination',
  'vendor', 'source-control', 'mcp-env', 'mcp-auth', 'api-connection', 'custom'];

/** The host keeps vault metadata as written. */
export const studioMetaParsers = Object.fromEntries(KINDS.map(kind => [kind, ({ meta }: { meta: unknown }) => meta as VaultMeta])) as unknown as VaultMetaParsers;

export function createStudioCipher(required: { readonly counters: CostCounters }) {
  const { counters } = required;
  const keyring = new FixedSiteKeyKeyring({ hex: 'ab'.repeat(32), hkdfSalt: 'another-studio' });
  const real = new AesGcmSecretSealer({ keyring });
  const sealer = {
    seal: real.seal.bind(real),
    open: async (...args: Parameters<typeof real.open>) => {
      const plaintext = await real.open(...args);
      counters.add({ name: 'sealerOpens' });
      counters.add({ name: 'sealerOpenBytes' }, { by: byteLength({ value: plaintext }) });
      return plaintext;
    },
  };
  return { keyring, sealer };
}

export function createStudioVault(required: { readonly counters: CostCounters }) {
  const { counters } = required;
  const { keyring, sealer } = createStudioCipher({ counters });
  const repo = new InMemoryVaultRepo({});
  let next = 0;
  const vault = new SecretsVaultService({ repo, sealer, keyring, metaParsers: studioMetaParsers, authorize: async () => {},
    now: () => '2031-03-04T05:06:07.000Z', newId: () => `vault-${++next}` });
  const list = vault.list.bind(vault);
  vault.list = async (...args: Parameters<typeof list>) => {
    const rows = await list(...args);
    counters.add({ name: 'vaultListCalls' });
    counters.add({ name: 'vaultListRows' }, { by: rows.length });
    counters.add({ name: 'vaultListBytes' }, { by: byteLength({ value: rows }) });
    return rows;
  };
  return { vault, repo, keyring, sealer };
}
