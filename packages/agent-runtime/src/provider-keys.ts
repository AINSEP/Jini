/**
 * @module provider-keys
 * The built-in provider tables and the one name mapping they imply. The data lives here, apart from the
 * definitions that declare it, so the key resolver does not load every CLI adapter.
 */
import type { RuntimeProviderKey } from '@jini-ai/core/contracts/agents';

/** Each CLI's providers, by agent id. */
export type ProviderKeyTables = Readonly<Record<string, readonly RuntimeProviderKey[]>>;

// OpenCode 1.19.6's own provider data lists GEMINI_API_KEY for `google`, but its Google SDK reads the
// key from GOOGLE_GENERATIVE_AI_API_KEY only. GOOGLE_API_KEY is deliberately not mapped.
export const OPENCODE_PROVIDER_KEYS: readonly RuntimeProviderKey[] = [{
  providerId: 'google', envName: 'GOOGLE_GENERATIVE_AI_API_KEY', label: 'Google Gemini',
  helpUrl: 'https://aistudio.google.com/apikey', alsoReadFrom: ['GEMINI_API_KEY'],
}];

/** Another CLI is one more entry here, and `providerKeys` on its definition. */
export const BUILT_IN_PROVIDER_KEY_TABLES: ProviderKeyTables = {
  opencode: OPENCODE_PROVIDER_KEYS,
  'opencode-acp': OPENCODE_PROVIDER_KEYS,
};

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
