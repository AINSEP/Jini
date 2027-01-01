import type { ByokConfig } from '@jini-ai/core/contracts/execution';
import type { SavedApiKey } from '@jini-ai/core/provider-keys';
import type { ProviderKeyTables } from './provider-keys.js';

/** Server only. The host binds reads and atomic edits to the current app and owner.
 * Persist only changed fields in the original credential store. Never log the callback or rows.
 */
export interface ProviderSecret {
  id: string;
  providerId: string;
  baseUrl: string | null;
  value: string;
  uses: readonly string[];
  savedAt: string | null;
  envName?: string;
  label?: string;
}
export interface SharedProviderKeyDeps {
  records: {
    read(): Promise<readonly ProviderSecret[]>;
    change(edit: (current: readonly ProviderSecret[]) => readonly ProviderSecret[]): Promise<void>;
  };
  providers: readonly { providerId: string; baseUrl: string; label: string }[];
  tables: ProviderKeyTables;
  check(row: ProviderSecret): Promise<boolean>;
  approveDelete(key: SavedApiKey): Promise<boolean>;
}

export function legacyChatKeys(config: ByokConfig): ProviderSecret[] {
  const entries = [
    [config.providerId ?? 'custom', config] as const,
    ...Object.entries(config.savedByProviderId ?? {}),
  ];
  return entries.flatMap(([providerId, draft]) => draft.apiKey ? [{
    id: 'chat/' + providerId, providerId, baseUrl: draft.baseUrl, value: draft.apiKey,
    savedAt: null, uses: ['chat'],
  }] : []);
}

export function legacyCliKey(input: {
  id: string; providerId: string; agentId: string; envName: string; value: string; savedAt?: string;
}): ProviderSecret {
  return {
    id: input.id, providerId: input.providerId, baseUrl: null, value: input.value,
    envName: input.envName, uses: [input.agentId], savedAt: input.savedAt ?? null,
  };
}

async function safe<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch { throw new Error('Provider key operation failed'); }
}

export function createSharedProviderKeys(deps: SharedProviderKeyDeps) {
  function metadata(row: ProviderSecret): SavedApiKey {
    const { id, providerId, savedAt } = row;
    const preset = deps.providers.find(p => p.providerId === providerId);
    return { id, providerId, savedAt, label: row.label ?? preset?.label ?? providerId,
      uses: [...row.uses], availableUses: [...row.uses] };
  }
  return { port: { list: () => safe(async () => (await deps.records.read()).map(metadata)) } };
}
