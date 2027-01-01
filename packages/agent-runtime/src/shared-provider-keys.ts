import { randomUUID } from "node:crypto";
import { providerKeyFields, type ApiKeysPort } from "@jini-ai/core/provider-keys";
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

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Unavailable');
  return value;
}

function credential(value: string) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value)) throw new Error('Invalid');
  return value.trim();
}

function selected(rows: readonly ProviderSecret[], id: string) {
  return required(rows.find(row => row.id === id));
}

function fieldFor(deps: SharedProviderKeyDeps, row: ProviderSecret, agent: string) {
  const provider = deps.tables[agent]?.find(p => p.providerId === row.providerId);
  if (!provider) return undefined;
  const fields = providerKeyFields({ provider });
  if (row.envName && fields.some(f => f.envName === row.envName)) return row.envName;
  return fields.length === 1 && fields[0]?.secret ? fields[0].envName : undefined;
}

function available(deps: SharedProviderKeyDeps, row: ProviderSecret) {
  const preset = deps.providers.find(p => p.providerId === row.providerId);
  const standard = row.baseUrl === null || row.baseUrl === preset?.baseUrl;
  if (!standard) return ['chat'];
  const agents = Object.keys(deps.tables).filter(agent => fieldFor(deps, row, agent));
  return preset ? ['chat', ...agents] : agents;
}

function toggle(row: ProviderSecret, use: string, enabled: boolean) {
  const uses = new Set(row.uses);
  if (enabled) uses.add(use);
  else uses.delete(use);
  return { ...row, uses: [...uses] };
}

export function createSharedProviderKeys(deps: SharedProviderKeyDeps) {
  const { records } = deps;
  function metadata(row: ProviderSecret): SavedApiKey {
    const { id, providerId, savedAt } = row;
    const preset = deps.providers.find(p => p.providerId === providerId);
    return { id, providerId, savedAt, label: row.label ?? preset?.label ?? providerId,
      uses: [...row.uses], availableUses: available(deps, row) };
  }
  function update(id: string, edit: (row: ProviderSecret) => ProviderSecret) {
    return safe(() => records.change(rows => {
      const target = selected(rows, id);
      return rows.map(row => row === target ? edit(row) : row);
    }));
  }
  const port: ApiKeysPort = {
    list: () => safe(async () => (await records.read()).map(metadata)),
    add: ({ providerId, value }) => safe(async () => {
      const preset = required(deps.providers.find(p => p.providerId === providerId));
      const row: ProviderSecret = {
        id: randomUUID(), providerId, baseUrl: preset.baseUrl, value: credential(value),
        savedAt: new Date().toISOString(), uses: [],
      };
      row.uses = available(deps, row).filter(use => ['chat','opencode','opencode-acp'].includes(use));
      await records.change(rows => [...rows, row]);
    }),
    replace: ({ id, value }) => update(id, row => ({
      ...row, value: credential(value), savedAt: new Date().toISOString(),
    })),
    switchUse: ({ id, use, enabled }) => update(id, row => {
      if (typeof enabled !== 'boolean' || !available(deps, row).includes(use)) throw new Error('Invalid');
      return toggle(row, use, enabled);
    }),
    check: ({ id }) => safe(async () => await deps.check(selected(await records.read(), id)) === true),
    remove: ({ id }) => safe(async () => {
      const before = selected(await records.read(), id);
      if (!await deps.approveDelete(metadata(before))) return false;
      await records.change(rows => {
        const current = selected(rows, id);
        if (current.value !== before.value || current.providerId !== before.providerId) throw new Error('Changed');
        return rows.filter(row => row !== current);
      });
      return true;
    }),
  };
  return { port };
}
