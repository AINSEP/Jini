import { providerKeyResult } from '@jini-ai/core/errors/catalog';
import { claudeAuthProfile } from "./defs/claude/auth.js";
import { codexAuthProfile } from "./defs/codex/auth.js";
import { BUILT_IN_PROVIDER_KEY_TABLES, OPENCODE_PROVIDER_KEYS } from "./provider-keys.js";
import { randomUUID } from "node:crypto";
import { providerKeyFields, type ApiKeysPort } from "@jini-ai/core/provider-keys";
import type { ByokConfig } from '@jini-ai/core/contracts/execution';
import type { SavedApiKey } from '@jini-ai/core/provider-keys';
import type { ProviderKeyTables } from './provider-keys.js';

import type { ProviderSecret, ProviderKeyRecords } from '@jini-ai/core/provider-keys';
export type { ProviderSecret } from '@jini-ai/core/provider-keys';

/**
 * Reads the keys a person saved for one CLI, from the host's store, possibly in another process. Leave out a
 * name with no saved key. Reject when a saved key may exist and cannot be read: no other key is then passed
 * under that name.
 * When providerId is present, read only that provider’s records, including for shared names.
 */
export type SavedProviderKeySource = (
  required: { agentId: string; providerId?: string; names: readonly string[] },
  optional: { signal: AbortSignal },
) => Promise<Readonly<Record<string, string | undefined>>>;

export interface SharedProviderKeyDeps {
  records: ProviderKeyRecords;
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
    envName: input.envName, sourceAgent: input.agentId, uses: [input.agentId], savedAt: input.savedAt ?? null,
  };
}

async function safe<T>(run: () => Promise<T>): Promise<T> {
  const result = await providerKeyResult(run);
  if (!result.ok) throw result.error;
  return result.value;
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

function keyRecord(deps: SharedProviderKeyDeps, row: ProviderSecret) {
  if (!row.sourceAgent) return true;
  const provider = deps.tables[row.sourceAgent]?.find(p => p.providerId === row.providerId);
  if (!provider) return true;
  const match = providerKeyFields({ provider }).find(field => field.envName === row.envName);
  return match?.secret !== false;
}

function fieldFor(deps: SharedProviderKeyDeps, row: ProviderSecret, agent: string) {
  const provider = deps.tables[agent]?.find(p => p.providerId === row.providerId);
  if (!provider) return undefined;
  const fields = providerKeyFields({ provider });
  if (row.envName && fields.some(f => f.envName === row.envName)) return row.envName;
  if (!keyRecord(deps, row)) return undefined;
  const secrets = fields.filter(field => field.secret);
  return secrets.length === 1 ? secrets[0]?.envName : undefined;
}

function available(deps: SharedProviderKeyDeps, row: ProviderSecret) {
  const preset = deps.providers.find(p => p.providerId === row.providerId);
  const standard = row.baseUrl === null || row.baseUrl === preset?.baseUrl;
  if (!standard) return ['chat'];
  const agents = Object.keys(deps.tables).filter(agent => fieldFor(deps, row, agent));
  return preset ? ['chat', ...agents] : agents;
}

function assertSame(current: ProviderSecret, before: ProviderSecret) {
  if (current.value !== before.value || current.providerId !== before.providerId
    || current.baseUrl !== before.baseUrl || current.shared !== before.shared) throw new Error('Changed');
}

function priority(row: ProviderSecret, use: string) {
  return row.useOrder?.[use] ?? 0;
}

// A later explicit selection wins without modifying another record or its fallback uses.
function toggle(row: ProviderSecret, use: string, enabled: boolean, rows: readonly ProviderSecret[]) {
  const uses = new Set(row.uses);
  if (enabled) uses.add(use);
  else uses.delete(use);
  const order = rows.reduce((max, item) => Math.max(max, priority(item, use)), 0);
  return { ...row, uses: [...uses], useOrder: { ...row.useOrder, [use]: order + 1 } };
}

function managementPort(deps: SharedProviderKeyDeps): ApiKeysPort {
  const { records } = deps;
  const managed = (row: ProviderSecret) => keyRecord(deps, row);
  function find(rows: readonly ProviderSecret[], id: string) {
    return selected(rows.filter(managed), id);
  }
  function metadata(row: ProviderSecret): SavedApiKey {
    const { id, providerId, savedAt } = row;
    const preset = deps.providers.find(p => p.providerId === providerId);
    return { id, providerId, savedAt, ...(records.chooseRemoval ? { shared: row.shared === true } : {}),
      label: row.label ?? preset?.label ?? providerId,
      uses: [...row.uses], availableUses: available(deps, row) };
  }
  function update(id: string, edit: (row: ProviderSecret, rows: readonly ProviderSecret[]) => ProviderSecret) {
    return changeRecords(records, rows => {
      const target = find(rows, id);
      return rows.map(row => row === target ? edit(row, rows) : row);
    });
  }
  const port: ApiKeysPort = {
    list: () => safe(async () => (await records.read()).filter(managed).map(metadata)),
    add: ({ providerId, value }) => safe(async () => {
      const preset = required(deps.providers.find(p => p.providerId === providerId));
      const row: ProviderSecret = {
        id: randomUUID(), providerId, label: preset.label, baseUrl: preset.baseUrl, value: credential(value),
        savedAt: new Date().toISOString(), uses: [],
      };
      row.uses = available(deps, row).filter(use => ['chat','opencode','opencode-acp'].includes(use));
      await records.change(rows => [...rows, row]);
    }),
    replace: ({ id, value }) => update(id, row => ({
      ...row, value: credential(value), savedAt: new Date().toISOString(),
    })),
    switchUse: ({ id, use, enabled }) => update(id, (row, rows) => {
      if (typeof enabled !== 'boolean' || !available(deps, row).includes(use)) throw new Error('Invalid');
      return toggle(row, use, enabled, rows);
    }),
    check: ({ id }) => safe(async () => await deps.check(find(await records.read(), id)) === true),
    ...(records.chooseRemoval ? { share: ({ id }: { id: string }) => changeRecords(records, rows => {
      const row = find(rows, id);
      if (row.shared) throw new Error('Already shared');
      const preset = deps.providers.find(p => p.providerId === row.providerId);
      const copy: ProviderSecret = {
        ...row, id: randomUUID(), shared: true, baseUrl: row.baseUrl ?? preset?.baseUrl ?? null,
        uses: [], useOrder: {},
      };
      return [...rows, copy];
    }) } : {}),
    remove: ({ id }) => safe(async () => {
      const before = find(await records.read(), id);
      const key = metadata(before);
      const scope = before.shared ? await records.chooseRemoval?.(key) : 'everywhere';
      if (scope === 'here') {
        await update(id, current => {
          assertSame(current, before);
          return { ...current, uses: [], useOrder: {} };
        });
        return true;
      }
      if (scope !== 'everywhere' || !await deps.approveDelete(key)) return false;
      await records.change(rows => {
        const current = find(rows, id);
        assertSame(current, before);
        return withoutRow(rows, current);
      });
      return true;
    }),
  };
  return port;
}

export function createSharedProviderKeys(deps: SharedProviderKeyDeps) {
  const { records } = deps;
  const port = managementPort(deps);
  async function matching(target: ProviderDestination, use: string) {
    const preset = deps.providers.find(p => p.providerId === target.providerId);
    return (await records.read()).filter(row =>
      row.providerId === target.providerId && row.uses.includes(use)
      && (row.baseUrl ?? preset?.baseUrl) === target.baseUrl)
      .sort((a, b) => priority(a, use) - priority(b, use));
  }

  /** Only for the server dispatch path. Never serialize this result. */
  function chatKey(target: ProviderDestination) {
    return safe(async () => (await matching(target, 'chat')).at(-1)?.value);
  }

  /** Bind to the effective launch destination, including any endpoint override. */
  function savedKeysFor(target: ProviderDestination): SavedProviderKeySource {
    return ({ agentId, providerId, names }) => safe(async () => {
      if (providerId !== target.providerId) return {};
      const rows = await matching(target, agentId);
      return fieldsForUse(deps, rows, agentId, names);
    });
  }
  return { port, chatKey, savedKeysFor };
}

interface ProviderDestination {
  providerId: string;
  /** Omit only for a CLI-only provider using its standard destination. */
  baseUrl?: string;
}

/** Use this same table for the management port and provider environment resolver.
 * Explicit host definitions take precedence over the native profiles.
 */
export function sharedProviderKeyTables({ tables = BUILT_IN_PROVIDER_KEY_TABLES }: { tables?: ProviderKeyTables } = {}): ProviderKeyTables {
  const native = (id: string, names: readonly string[]) =>
    OPENCODE_PROVIDER_KEYS.filter(key => key.providerId === id && names.includes(key.envName));
  return {
    ...tables,
    claude: tables.claude ?? native('anthropic', claudeAuthProfile.apiKeyEnv),
    codex: tables.codex ?? native('openai', codexAuthProfile.apiKeyEnv),
  };
}

function changeRecords(records: ProviderKeyRecords, edit: Parameters<ProviderKeyRecords['change']>[0]) {
  return safe(() => records.change(edit));
}

function withoutRow(rows: readonly ProviderSecret[], current: ProviderSecret) {
  return rows.filter(row => row !== current);
}

function fieldsForUse(deps: SharedProviderKeyDeps, rows: ProviderSecret[], agentId: string, names: readonly string[]) {
  return Object.fromEntries(rows.flatMap(row => {
    const name = fieldFor(deps, row, agentId);
    return name && names.includes(name) ? [[name, row.value]] : [];
  }));
}
