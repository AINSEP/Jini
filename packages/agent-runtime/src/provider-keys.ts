/**
 * @module provider-keys
 * The provider table each CLI definition declares, and the one name mapping it implies.
 */
import type { RuntimeAgentDef, RuntimeProviderKey } from '@jini-ai/core/contracts/agents';

/** Each CLI's providers, by agent id. */
export type ProviderKeyTables = Readonly<Record<string, readonly RuntimeProviderKey[]>>;

export function providerKeyTables({ defs }: { defs: readonly Pick<RuntimeAgentDef, 'id' | 'providerKeys'>[] }): ProviderKeyTables {
  return Object.fromEntries(defs.flatMap(def => (def.providerKeys?.length ? [[def.id, def.providerKeys]] : [])));
}

/**
 * A key already present under another name the host forwards is also passed under the name the CLI
 * reads. It only copies within one child's environment, so it lets no new variable out of the host.
 */
export function withProviderKeyAliases<Env extends Readonly<Record<string, string | undefined>>>(
  { env, keys }: { env: Env; keys: readonly RuntimeProviderKey[] | undefined },
): Env {
  const added: Record<string, string> = {};
  for (const { envName, alsoReadFrom = [] } of keys ?? []) {
    const value = env[envName] ? undefined : alsoReadFrom.map(name => env[name]).find(Boolean);
    if (value !== undefined) added[envName] = value;
  }
  return Object.keys(added).length ? { ...env, ...added } : env;
}
