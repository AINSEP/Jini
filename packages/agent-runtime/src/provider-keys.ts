/**
 * @module provider-keys
 * The built-in provider tables and the one name mapping they imply. The data lives here, apart from the
 * definitions that declare it, so the key resolver does not load every CLI adapter.
 */
import type { RuntimeProviderKey } from '@jini-ai/core/contracts/agents';
import { providerKeyFields } from '@jini-ai/core/provider-keys';
import { PROVIDER_CATALOG_SNAPSHOT } from './catalog/provider-snapshot.js';
import { providerKeysFromCatalog, type ProviderCatalog } from './provider-key-catalog.js';

/** Each CLI's providers, by agent id. */
export type ProviderKeyTables = Readonly<Record<string, readonly RuntimeProviderKey[]>>;

/**
 * OpenCode takes any provider in the models.dev catalog. Pass a fresher catalog (for example from
 * `fetchModelCatalog` in `@jini-ai/agent-harness`) to replace the shipped snapshot.
 */
export function opencodeProviderKeyTables({ catalog = PROVIDER_CATALOG_SNAPSHOT }: { catalog?: ProviderCatalog } = {}): ProviderKeyTables {
  const keys = providerKeysFromCatalog({ catalog });
  return { opencode: keys, 'opencode-acp': keys };
}

/** Another CLI is one more entry here, and `providerKeys` on its definition. */
export const BUILT_IN_PROVIDER_KEY_TABLES: ProviderKeyTables = opencodeProviderKeyTables();
export const OPENCODE_PROVIDER_KEYS: readonly RuntimeProviderKey[] = BUILT_IN_PROVIDER_KEY_TABLES.opencode!;

/**
 * A key already present under another name the host forwards is also passed under the name the CLI
 * reads. It only copies within one child's environment, so it lets no new variable out of the host.
 */
export function withProviderKeyAliases<Env extends Readonly<Record<string, string | undefined>>>(
  { env, keys }: { env: Env; keys: readonly RuntimeProviderKey[] | undefined },
): Env {
  const added: Record<string, string> = {};
  for (const { envName, alsoReadFrom = [] } of (keys ?? []).flatMap(provider => providerKeyFields({ provider }))) {
    const value = env[envName] ? undefined : alsoReadFrom.map(name => env[name]).find(Boolean);
    if (value !== undefined) added[envName] = value;
  }
  return Object.keys(added).length ? { ...env, ...added } : env;
}
