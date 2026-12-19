import {
  PROVIDER_ID_PATTERN, ProviderRegistryError, type ProviderRegistry, type RegisteredProvider,
} from '../provider-registry.js';

export interface ProviderIdAliases {
  resolve(id: string): string;
  get<T>(registry: ProviderRegistry<T>, id: string): RegisteredProvider<T> | undefined;
}

/** Read-only mapping. No implicit substitution and no shadowing of canonical ids. */
export function createProviderIdAliases(mapping: Readonly<Record<string, string>>): ProviderIdAliases {
  const aliases = new Map(Object.entries(mapping));
  for (const [legacy, id] of aliases) {
    if (!legacy.includes('-') || !/^[a-z][a-z0-9_-]*$/.test(legacy) || typeof id !== 'string' || !PROVIDER_ID_PATTERN.test(id)) {
      throw new ProviderRegistryError({ code: 'invalid_id', message: 'Expected a hyphenated alias and a valid target provider id.' });
    }
  }
  const resolve = (id: string) => aliases.get(id) ?? id;
  return Object.freeze({
    resolve,
    get<T>(registry: ProviderRegistry<T>, id: string) { return registry.get({ id: resolve(id) }); },
  });
}
