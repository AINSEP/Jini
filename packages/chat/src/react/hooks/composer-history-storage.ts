import { normalizeComposerHistory, type ComposerHistoryStoragePort } from '../../core/composer-history.js';

const COMPOSER_HISTORY_STORAGE_PREFIX = 'jini:composer-history:v1:';

/** Browser default; private/embedded hosts may replace this port without changing recall. */
export function createBrowserComposerHistoryStorage(
  _required: {},
  { storage }: { storage?: Pick<Storage, 'getItem' | 'setItem'> } = {},
): ComposerHistoryStoragePort {
  const memory = new Map<string, readonly string[]>();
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
            memory.set(scope, entries);
            return entries;
          }
        }
      } catch {
        // Storage denial/corruption must not disable draft editing or in-memory recall.
      }
      return normalizeComposerHistory({ entries: memory.get(scope) ?? [] }, { cap });
    },
    async write({ scope, entries }, { cap = 100 } = {}) {
      const normalized = normalizeComposerHistory({ entries }, { cap });
      memory.set(scope, normalized);
      try {
        resolveStorage()?.setItem(COMPOSER_HISTORY_STORAGE_PREFIX + encodeURIComponent(scope), JSON.stringify(normalized));
      } catch {
        // Quota/denial falls back to the same scoped in-memory list.
      }
    },
  };
}

export const browserComposerHistoryStorage = createBrowserComposerHistoryStorage({});
