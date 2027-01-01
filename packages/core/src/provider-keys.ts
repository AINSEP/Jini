/**
 * @module provider-keys
 * What a host and a save card need to know about a CLI's provider table: the values each provider
 * takes, a bounded search, which providers are already saved, and which variable names a catalog
 * may introduce. No value is ever read here.
 */
import type { RuntimeProviderKey, RuntimeProviderKeyField } from './contracts/agents/definition.js';

export type { RuntimeProviderKey, RuntimeProviderKeyField };
export const DEFAULT_PROVIDER_SEARCH_LIMIT = 10;

/** A single-key provider is one required secret field. */
export function providerKeyFields({ provider }: { provider: RuntimeProviderKey }): readonly RuntimeProviderKeyField[] {
  if (provider.fields) return provider.fields;
  const { envName, alsoReadFrom } = provider;
  return [{ envName, label: 'API key', secret: true, required: true, ...(alsoReadFrom ? { alsoReadFrom } : {}) }];
}

/** Lower is better; `undefined` does not match. */
function rank(provider: RuntimeProviderKey, query: string): number | undefined {
  const texts = [provider.providerId.toLowerCase(), provider.label.toLowerCase()];
  if (texts.includes(query)) return 0;
  if (texts.some(text => text.startsWith(query))) return 1;
  return texts.some(text => text.includes(query)) ? 2 : undefined;
}

/** Providers whose id or name matches, best first, never more than `limit`. An empty query matches all. */
export function searchProviderKeys(
  { providers, query = '' }: { providers: readonly RuntimeProviderKey[]; query?: string },
  { limit = DEFAULT_PROVIDER_SEARCH_LIMIT, offset = 0 }: { limit?: number; offset?: number } = {},
): { readonly matches: readonly RuntimeProviderKey[]; readonly total: number } {
  const wanted = query.trim().toLowerCase();
  const ranked = providers.flatMap(provider => {
    const score = wanted === '' ? 2 : rank(provider, wanted);
    return score === undefined ? [] : [{ provider, score }];
  }).sort((a, b) => a.score - b.score);
  return { matches: ranked.slice(offset, offset + limit).map(entry => entry.provider), total: ranked.length };
}

/** True when every required value is saved and, for alternatives, one whole group is. */
export function isProviderKeySaved({ provider, savedNames }: { provider: RuntimeProviderKey; savedNames: ReadonlySet<string> }): boolean {
  const required = providerKeyFields({ provider }).filter(field => field.required);
  const groups = provider.requiredOneOf;
  if (groups) return required.every(field => savedNames.has(field.envName)) && groups.some(group => group.every(name => savedNames.has(name)));
  if (required.length === 0) return savedNames.has(provider.envName);
  return required.every(field => savedNames.has(field.envName));
}

/**
 * One page of a provider picker: {@link searchProviderKeys} plus whether each provider is saved.
 * `savedNames` are the variable names the host's store holds a value for.
 */
export function listProviderKeys(
  { providers, savedNames }: { providers: readonly RuntimeProviderKey[]; savedNames: ReadonlySet<string> },
  optional: { query?: string; limit?: number; offset?: number } = {},
): { readonly providers: readonly (RuntimeProviderKey & { readonly saved: boolean })[]; readonly total: number } {
  const { matches, total } = searchProviderKeys({ providers, query: optional.query ?? '' }, optional);
  return { providers: matches.map(provider => ({ ...provider, saved: isProviderKeySaved({ provider, savedNames }) })), total };
}

const CATALOG_NAME = /^[A-Z0-9][A-Z0-9_]{0,127}$/;
/** The only shapes a provider setting takes. `PATH`, `NODE_OPTIONS` or `BASH_ENV` have none of them. */
const SETTING_SUFFIX = /_(?:KEY|APIKEY|KEY_ID|TOKEN|SECRET|PAT|ID|PROJECT|LOCATION|REGION|HOST|URL|ENDPOINT|NAME|ACCOUNT|CREDENTIALS)$/;
/** Families that steer how a process or one of its tools loads or connects, whatever their suffix. */
const PROCESS_PREFIXES = ['NODE_', 'LD_', 'DYLD_', 'JINI_', 'NPM_', 'GIT_', 'SSH_', 'BUN_', 'DENO_', 'DOCKER_', 'OPENCODE_', 'XDG_', 'PYTHON', 'PERL', 'RUBY', 'JAVA_', 'BASH_', 'ZSH', 'SSL_', 'CURL_'];

// Provider credentials the shape rule would refuse: OpenCode's own key, in the namespace that otherwise
// configures it, and Bedrock's bearer token, which does not end like a credential.
const KNOWN_CREDENTIALS: ReadonlySet<string> = new Set(['OPENCODE_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK']);

/** Whether catalog data may introduce this variable name. Catalog data is downloaded, so it cannot be trusted to. */
export function isCatalogEnvName({ name }: { name: string }): boolean {
  if (KNOWN_CREDENTIALS.has(name)) return true;
  return CATALOG_NAME.test(name) && SETTING_SUFFIX.test(name) && !PROCESS_PREFIXES.some(prefix => name.startsWith(prefix));
}

/** App-scoped metadata. No hints, lengths or credential fields. */
export interface SavedApiKey {
  /** Absent on hosts using only app storage. */
  shared?: boolean;
  id: string;
  providerId: string;
  label: string;
  savedAt: string | null;
  uses: readonly string[];
  availableUses: readonly string[];
}
export interface ApiKeyTarget { id: string }
export interface ApiKeySwitch extends ApiKeyTarget { use: string; enabled: boolean }
export interface ApiKeyAdd { providerId: string; value: string }
export interface ApiKeyReplace extends ApiKeyTarget { value: string }

export interface ApiKeysPort {
  list(): Promise<readonly SavedApiKey[]>;
  add(input: ApiKeyAdd): Promise<void>;
  replace(input: ApiKeyReplace): Promise<void>;
  switchUse(input: ApiKeySwitch): Promise<void>;
  check(input: ApiKeyTarget): Promise<boolean>;
  share?(input: ApiKeyTarget): Promise<void>;
  remove(input: ApiKeyTarget): Promise<boolean>;
}

/** Project explicitly at transport boundaries, including when a host returns a wider row. */
export function apiKeyMetadata({ id, label, providerId, uses, availableUses, savedAt, shared }: SavedApiKey): SavedApiKey {
  return { id, label, providerId, uses: [...uses], availableUses: [...availableUses], savedAt,
    ...(typeof shared === "boolean" ? { shared } : {}) };
}

/** Server only. The host binds reads and atomic edits to the current app and owner.
 * Persist only changed fields in the original credential store. Never log the callback or rows.
 */
export interface ProviderSecret {
  shared?: boolean;
  id: string;
  providerId: string;
  baseUrl: string | null;
  value: string;
  uses: readonly string[];
  savedAt: string | null;
  envName?: string;
  sourceAgent?: string;
  useOrder?: Readonly<Record<string, number>>;
  label?: string;
}

export interface ProviderKeyRecords {
  /** Present only for the desktop store. Scope comes from the person, never tool input. */
  chooseRemoval?(key: SavedApiKey): Promise<'here' | 'everywhere' | 'cancel'>;
  read(): Promise<readonly ProviderSecret[]>;
  change(edit: (current: readonly ProviderSecret[]) => readonly ProviderSecret[]): Promise<void>;
}
