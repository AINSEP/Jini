/**
 * @file The operation-scoped definition fence.
 *
 * Jini's canonical resolver is reused unchanged, but every delegated `findActiveDefinition`
 * lookup passes through this view of the repository first. Three things are refused here, before
 * a value can be read or written:
 *
 * 1. **A stale generation.** `assertCurrent` re-checks the pinned policy generation, grant epoch
 *    and host binding, so a lookup that resumes after a revocation or policy change fails even
 *    when the canonical resolver's `WeakMap` still holds an old definition.
 * 2. **A namespace escape.** `resolveDefinitionRaw` follows `aliasOfNamespace`, including an
 *    alias created by a cross-namespace rename. Supplying the app namespace as the entry does
 *    not stop the second hop; this fence compares every requested namespace to the bound one.
 * 3. **A secret definition.** Secret settings keep their own ownership outside the app
 *    adapter; the app-facing client must never read or write one, not even as an alias target.
 *
 * Refusals are thrown, never returned as `null`: `null` means "not found" to the canonical
 * resolver, which would then fall back to the platform partition and bypass the fence.
 *
 * The view is created per operation. Jini's definition cache is keyed by repository identity
 * (`WeakMap<SettingsRepoPort, ...>`), so a fresh wrapper per operation cannot be served from a
 * definition cached before separate host invalidation.
 */
import type { SettingsRepoPort } from '@jini-ai/core/settings';
import { SettingsNamespaceEscapeError, SettingsSecretDefinitionError } from './errors.js';

/**
 * Wraps the canonical repository for one operation.
 *
 * @example
 * const repo = createFencedSettingsRepo({ repo: deps.repo, namespace: binding.namespace, assertCurrent });
 * await getEffective({ deps: { repo }, namespace: binding.namespace, key, scopeContext });
 * @throws {SettingsNamespaceEscapeError} when a lookup leaves the bound namespace.
 * @throws {SettingsSecretDefinitionError} when a lookup resolves a secret definition.
 * @complexity O(1) per method call; one extra comparison per definition lookup.
 */
export function createFencedSettingsRepo(required: {
  repo: SettingsRepoPort;
  namespace: string;
  assertCurrent: () => void;
}): SettingsRepoPort {
  const { repo, namespace, assertCurrent } = required;
  const findActiveDefinition: SettingsRepoPort['findActiveDefinition'] = async input => {
    assertCurrent();
    if (input.namespace !== namespace) {
      throw new SettingsNamespaceEscapeError({ requested: input.namespace, bound: namespace });
    }
    const found = await repo.findActiveDefinition(input);
    assertCurrent();
    if (found !== null && found.secret === true) {
      throw new SettingsSecretDefinitionError({ namespace: found.namespace, key: found.key });
    }
    if (found !== null && found.namespace !== namespace) {
      throw new SettingsNamespaceEscapeError({ requested: found.namespace, bound: namespace });
    }
    return found;
  };
  return new Proxy(repo, {
    get(target, property) {
      if (property === 'findActiveDefinition') return findActiveDefinition;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
