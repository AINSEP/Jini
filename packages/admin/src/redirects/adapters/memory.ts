import { VERSION_CONFLICT_CODE } from '@jini-ai/core/optimistic-concurrency';
import { VERSION_CONFLICT_MESSAGE } from '../../shell/lib/version-conflict.js';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import type { AdminRedirect, AdminRedirectCreateInput, AdminRedirectHitStats, AdminRedirectImportResult, AdminRedirectsPort } from '../../core/ports/redirects.js';
function createRedirectWriter(rows: Map<string, AdminRedirect>, validate: ((input: AdminRedirectCreateInput) => void) | undefined) {
  let nextId = 1;
  /** The core port documents reference-host rejection of a regex `matchType`. A supplied
   *  validator owns alternate hosts and sees the whole candidate instead. */
  function validateOrRejectRegex(candidate: AdminRedirectCreateInput, matchType: string | undefined) {
    if (validate) {
      validate(candidate);
      return;
    }
    if (matchType === 'regex') throw new AdminApiError({ message: 'regex match type is not supported', status: 400 }, { code: 'REDIRECT_VALIDATION_ERROR' });
  }
  function create(input: AdminRedirectCreateInput, source: 'manual' | 'import'): AdminRedirect {
    validateOrRejectRegex(input, input.matchType);
    let id: string;
    do { id = `memory-redirect-${nextId}`; nextId += 1; } while (rows.has(id));
    const row: AdminRedirect = Object.freeze({ ...input, id, status: 'active', override: input.override ?? false,
      priority: input.priority ?? 0, source, sourceEntryId: null, fromPathAtCapture: null, toPathAtCapture: null,
      createdByPrincipal: 'memory-principal', createdByPluginId: null,
      createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), version: 1 });
    rows.set(id, row);
    return row;
  }
  return { create, validateOrRejectRegex };
}

function createRedirectImporter({ create, onImport }: {
  create: (input: AdminRedirectCreateInput, source: 'manual' | 'import') => AdminRedirect;
  onImport: ((rules: readonly AdminRedirectCreateInput[]) => AdminRedirectImportResult | undefined) | undefined;
}): AdminRedirectsPort['importRedirects'] {
  return async function importRedirects({ rules }) {
    const overridden = onImport?.(rules);
    if (overridden) return overridden;
    const created: AdminRedirect[] = [], failed: AdminRedirectImportResult['failed'][number][] = [];
    // One failed item never discards successful siblings; no per-item network I/O.
    for (const [index, input] of rules.entries()) {
      try { created.push(create(input, 'import')); }
      catch (error) {
        failed.push({ index, code: error instanceof AdminApiError ? error.code ?? 'INTERNAL_ERROR' : 'INTERNAL_ERROR',
          message: error instanceof AdminApiError ? error.message : 'an internal error occurred' });
      }
    }
    return { created: Object.freeze(created), failed: Object.freeze(failed) };
  };
}

/** Presentation backend, not a routing engine: host validators/origin policy remain server owned.
 * Optional validation lets a host model its own open match vocabulary without a second schema.
 * @example createMemoryRedirectsApi({ redirects: [] }, {});
 */
export function createMemoryRedirectsApi(
  { redirects = [], hits = {} }: { redirects?: readonly AdminRedirect[]; hits?: Readonly<Record<string, AdminRedirectHitStats>> },
  { validate, onImport }: {
    validate?: (input: AdminRedirectCreateInput) => void;
    onImport?: (rules: readonly AdminRedirectCreateInput[]) => AdminRedirectImportResult | undefined;
  } = {},
): AdminRedirectsPort {
  const rows = new Map(redirects.map(row => [row.id, Object.freeze({ ...row })]));
  const stats = new Map(Object.entries(hits).map(([id, value]) => [id, Object.freeze({ ...value })]));
  // Ids removed to the Trash: hidden from the list, still readable by id, restored by `status: 'active'`.
  const trashed = new Set<string>();
  function get(id: string): AdminRedirect {
    const row = rows.get(id);
    if (!row) throw new AdminApiError({ message: `redirect '${id}' was not found`, status: 404 }, { code: 'REDIRECT_NOT_FOUND' });
    return row;
  }
  const { create, validateOrRejectRegex } = createRedirectWriter(rows, validate);
  return {
    async listRedirects(_required, filter = {}) {
      const matches = (wanted: string | undefined, actual: string) => wanted === undefined || actual === wanted;
      return Object.freeze([...rows.values()].filter(row => !trashed.has(row.id) &&
        matches(filter.status, row.status) && matches(filter.source, row.source) && matches(filter.matchType, row.matchType)));
    },
    async getRedirect({ id }) { return get(id); },
    async createRedirect(input, options = {}) { return create({ ...input, ...options }, 'manual'); },
    async updateRedirect({ id }, { expectedVersion, ...patch } = {}) {
      const before = get(id);
      if (expectedVersion !== undefined && expectedVersion !== before.version) {
        throw new AdminApiError({ message: VERSION_CONFLICT_MESSAGE, status: 409 }, {
          code: VERSION_CONFLICT_CODE, body: { currentVersion: before.version },
        });
      }
      const next = { ...before, ...patch };
      validateOrRejectRegex(next, patch.matchType);
      const row = Object.freeze({ ...next, version: before.version + 1 });
      rows.set(id, row);
      if (patch.status === 'active') trashed.delete(id);
      return row;
    },
    async tombstoneRedirect({ id }) {
      const row = get(id);
      // Keyed on the Trash, not on `status`: a rule already toggled off still moves to the Trash.
      if (trashed.has(id)) return row;
      const disabled = Object.freeze({ ...row, status: 'disabled', version: row.version + 1 });
      rows.set(id, disabled);
      trashed.add(id);
      return disabled;
    },
    async getRedirectHitStats({ id }) {
      get(id);
      return stats.get(id) ?? Object.freeze({ redirectId: id, hitCount: 0, lastHitAt: null });
    },
    importRedirects: createRedirectImporter({ create, onImport }),
  };
}
