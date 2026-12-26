import { normalizeComposerHistory, type ComposerHistoryStoragePort } from '../../core/composer-history.js';

const MAX_IN_MEMORY_SCOPES = 50;
const COMPOSER_HISTORY_STORAGE_PREFIX = 'jini:composer-history:v1:';

/** Browser default; private/embedded hosts may replace this port without changing recall. */
export function createBrowserComposerHistoryStorage(
  _required: {},
  { storage }: { storage?: Pick<Storage, 'getItem' | 'setItem'> } = {},
): ComposerHistoryStoragePort {
  const memory = new Map<string, readonly string[]>();
  function remember(scope: string, entries: readonly string[]): void {
    memory.delete(scope);
    if (entries.length === 0) return;
    if (memory.size >= MAX_IN_MEMORY_SCOPES) {
      const oldest = memory.keys().next();
      if (!oldest.done) memory.delete(oldest.value);
    }
    memory.set(scope, entries);
  }
  function resolveStorage() {
    // Accessing localStorage itself can throw (sandboxed embeds/private browsing).
    return storage ?? globalThis.localStorage;
  }
  return {
    async read({ scope }, { cap = 100 } = {}) {
      try {
        const raw = resolveStorage()?.getItem(COMPOSER_HISTORY_STORAGE_PREFIX + encodeURIComponent(scope));
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const entries = normalizeComposerHistory({ entries: parsed.filter((value): value is string => typeof value === 'string') }, { cap });
            remember(scope, entries);
            return entries;
          }
        }
      } catch {
        // Storage denial/corruption must not disable draft editing or in-memory recall.
      }
      const cached = memory.get(scope);
      if (cached) remember(scope, cached);
      return normalizeComposerHistory({ entries: cached ?? [] }, { cap });
    },
    async write({ scope, entries }, { cap = 100 } = {}) {
      const normalized = normalizeComposerHistory({ entries }, { cap });
      remember(scope, normalized);
      try {
        resolveStorage()?.setItem(COMPOSER_HISTORY_STORAGE_PREFIX + encodeURIComponent(scope), JSON.stringify(normalized));
      } catch {
        // Quota/denial falls back to the same scoped in-memory list.
      }
    },
  };
}

export const browserComposerHistoryStorage = createBrowserComposerHistoryStorage({});
