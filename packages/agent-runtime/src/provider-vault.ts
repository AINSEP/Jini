import type { SecretsVaultService } from '@jini-ai/core/contracts/site/secrets-credential-sets';
import type { VaultMeta, VaultSummary } from '@jini-ai/core/contracts/vault';
import type { ProviderSecret, SharedProviderKeyDeps } from './shared-provider-keys.js';

type Records = SharedProviderKeyDeps['records'];
interface Options {
  scope: { workspaceId: string; principalId: string; ownerKey: string };
  vault: Pick<SecretsVaultService, 'list' | 'get' | 'put' | 'delete'>;
  /** The original CLI store, with stable IDs distinct from vault IDs. */
  cli?: Records;
  /** Resolve only from an exact known endpoint for older rows without a preset ID. */
  providerForEndpoint?: (baseUrl: string) => string | undefined;
}

interface Entry { row: ProviderSecret; summary: VaultSummary; payload: VaultMeta }

function useOrder(payload: VaultMeta): Record<string, number> {
  const order = payload.useOrder;
  if (!order || typeof order !== 'object' || Array.isArray(order)) return {};
  return Object.fromEntries(Object.entries(order).flatMap(([use, rank]) =>
    typeof rank === 'number' && Number.isSafeInteger(rank) ? [[use, rank]] : []));
}

function fromVault(summary: VaultSummary, payload: VaultMeta, options: Options): ProviderSecret {
  const baseUrl = typeof summary.meta.baseUrl === 'string' ? summary.meta.baseUrl : summary.binding ?? '';
  const providerId = summary.provider ?? options.providerForEndpoint?.(baseUrl) ?? 'custom';
  const uses = payload.uses === undefined ? ['chat'] : payload.uses;
  if (!Array.isArray(uses) || !uses.every(item => typeof item === 'string')) throw new Error('Invalid uses');
  return {
    id: summary.id, providerId, baseUrl, useOrder: useOrder(payload), value: String(payload.apiKey), uses,
    label: summary.label, savedAt: typeof payload.savedAt === 'string' ? payload.savedAt : summary.updatedAt,
  };
}

async function readVault(options: Options) {
  const scope = { ...options.scope, kind: 'personal-execution' as const };
  const entries: Entry[] = [];
  for (const { id, binding } of await options.vault.list(scope)) {
    const record = await options.vault.get({ ...scope, id, binding });
    if (typeof record?.payload?.apiKey !== 'string' || !record.payload.apiKey) continue;
    const { summary, payload } = record;
    entries.push({ summary, payload, row: fromVault(summary, payload, options) });
  }
  return entries;
}

function sealedFields(row: ProviderSecret) {
  return { useOrder: { ...row.useOrder }, apiKey: row.value, uses: [...row.uses], savedAt: row.savedAt };
}

async function writeVault(options: Options, entry: Entry, next?: ProviderSecret) {
  const { summary, payload } = entry;
  const identity = { ...options.scope, kind: 'personal-execution' as const,
    id: summary.id, binding: summary.binding, expectedRevision: summary.revision };
  if (!next) {
    if (!await options.vault.delete(identity)) throw new Error('Changed');
    return;
  }
  await options.vault.put({ ...identity, provider: summary.provider, label: summary.label,
    meta: summary.meta, payload: { ...payload, ...sealedFields(next) } });
}

function writeCli(cli: Records, old: ProviderSecret, next?: ProviderSecret) {
  return cli.change(rows => {
    const current = rows.find(row => row.id === old.id);
    if (!current || current.value !== old.value || current.uses.join() !== old.uses.join()) throw new Error('Changed');
    return rows.flatMap(row => row === current ? next ?? [] : row);
  });
}

/** Each management operation edits one source row. Reading never migrates a profile. */
export function providerVaultRecords(options: Options): Records {
  async function snapshot() {
    const entries = await readVault(options);
    const rows = [...entries.map(entry => entry.row), ...await options.cli?.read() ?? []];
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('Duplicate identity');
    return { rows, entries };
  }
  return {
    read: async () => (await snapshot()).rows,
    async change(edit) {
      const { rows, entries } = await snapshot();
      const next = edit(rows);
      const old = rows.find(row => !next.includes(row));
      const changed = next.find(row => !rows.includes(row));
      if (old) {
        const entry = entries.find(item => item.row === old);
        if (entry) return await writeVault(options, entry, changed);
        if (options.cli) return await writeCli(options.cli, old, changed);
        return undefined;
      }
      if (changed) {
        await options.vault.put({ ...options.scope, kind: 'personal-execution', binding: changed.baseUrl,
          provider: changed.providerId, label: changed.label ?? changed.providerId, expectedRevision: null,
          meta: { baseUrl: changed.baseUrl ?? '' }, payload: sealedFields(changed) });
      }
      return undefined;
    },
  };
}
