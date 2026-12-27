import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { useT } from '../../../i18n/index.js';
import { isActionPending, withPendingAction, withoutPendingAction } from '../../../../utils/pending-actions.js';
import { DRAFT_TEST_SCOPE } from '../../constants.js';
import type { SourceConfigDependencies, SourceConfigPort } from '../../ports.js';
import {
  removeSourceById,
  updateSourceById,
  upsertSourceById,
} from '../../rules.js';
import type {
  SourceActionKind,
  SourceConfigItem,
  SourceTestResult,
  SourceFieldValues,
  SourceUpdateInput,
  SourceUpdateResult,
} from '../../types.js';
import { useSourceFailureCopy, type SourceFailure } from './source-failure-copy.hooks.js';

export interface SourceConfigListCapabilities {
  canTest: boolean;
  canRefresh: boolean;
  canSetTrust: boolean;
  canUpdate: boolean;
}

export interface UseSourceConfigListParams<TSource extends SourceConfigItem> {
  port: SourceConfigPort<TSource>;
}

export interface SourceConfigListController<TSource extends SourceConfigItem> {
  sources: TSource[];
  loading: boolean;
  error: string | null;
  pendingKeys: ReadonlySet<string>;
  testResults: Record<string, SourceTestResult>;
  capabilities: SourceConfigListCapabilities;
  isPending: (id: string, kind: SourceActionKind) => boolean;
  reload: () => Promise<void>;
  addSourceToList: (source: TSource) => void;
  remove: (id: string) => Promise<void>;
  refresh: (id: string) => Promise<void>;
  setTrust: (id: string, trust: string) => Promise<void>;
  /**
   * `id === undefined` tests the add-form's still-unsaved draft (the byok
   * "test before save" flow — see `ports.ts`'s `testSource` doc comment);
   * pending/result state for that case is tracked under
   * {@link DRAFT_TEST_SCOPE} instead of a real item id.
   */
  test: (id: string | undefined, draft?: SourceFieldValues) => Promise<void>;
  /**
   * Patches an existing source's `label`/`enabled`/`fields` (see `ports.ts`'s
   * `updateSource` doc comment). No-op when the port has no `updateSource`.
   *
   * **Passes `patch` through unvalidated, deliberately** — this hook is given a
   * `port` and no `fieldSpecs`, so it has nothing to validate against. The
   * shipped edit UI (`SourceConfigItemCard`) runs `validateSourceDraft` before
   * calling this, the same check the add form runs; a host driving this method
   * directly owns that check itself, exactly as `validateSourceDraft`'s own doc
   * says for `addSource`. Stated here because the gap used to be silent: the
   * edit path ran no validation at any layer.
   */
  update: (id: string, patch: SourceUpdateInput) => Promise<SourceUpdateResult>;
}

const LOAD_FAILED_MESSAGE = 'Failed to load sources.';
const REMOVE_FAILED_MESSAGE = 'Failed to remove the source.';
/** The item card's own save failure sentence, so both read the same. */
const UPDATE_FAILED_MESSAGE = 'Could not save changes.';

type SetSources<TSource> = Dispatch<SetStateAction<TSource[]>>;
type SetPendingKeys = Dispatch<SetStateAction<ReadonlySet<string>>>;
type FailureCopy = (failure: SourceFailure) => string;

/** The view translates `error` by exact key, which a trailing error id would defeat. */
function translateLead({ error, t }: { error: string; t: (key: string) => string }, _optional = {}): string {
  const lead = [LOAD_FAILED_MESSAGE, REMOVE_FAILED_MESSAGE].find((message) => error.startsWith(`${message} (`));
  return lead === undefined ? error : `${t(lead)}${error.slice(lead.length)}`;
}

/** Loads the source list from the port; `reload` re-fetches. */
function useSourceListLoader<TSource extends SourceConfigItem>(port: SourceConfigPort<TSource>, failureCopy: FailureCopy) {
  const [sources, setSources] = useState<TSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const fetched = await port.fetchSources();
      setSources(fetched);
      setError(null);
    } catch (error) {
      setError(failureCopy({ error, fallback: LOAD_FAILED_MESSAGE, step: 'Load sources', operation: 'sources.list' }));
    } finally {
      setLoading(false);
    }
  }, [port, failureCopy]);

  useEffect(() => {
    void reload();
    // `reload` is port-derived, so its identity changes only when the port changes.
  }, [reload]);

  return { sources, setSources, loading, error, setError, reload };
}

/** Marks `key`/`kind` pending for the duration of `task`, even if it throws. */
async function runPending<T>({ setPendingKeys, key, kind, task }: {
  setPendingKeys: SetPendingKeys;
  key: string;
  kind: SourceActionKind;
  task: () => Promise<T>;
}): Promise<T> {
  setPendingKeys((current) => withPendingAction({ pendingKeys: current, id: key, kind }));
  try {
    return await task();
  } finally {
    setPendingKeys((current) => withoutPendingAction({ pendingKeys: current, id: key, kind }));
  }
}

/** Source test runs (a saved item, or the add-form's unsaved draft) and their results. */
function useSourceTester<TSource extends SourceConfigItem>(
  { port, setPendingKeys }: { port: SourceConfigPort<TSource>; setPendingKeys: SetPendingKeys },
  _optional: Record<string, never> = {},
) {
  const [testResults, setTestResults] = useState<Record<string, SourceTestResult>>({});

  const test = useCallback(
    async (id: string | undefined, draft?: SourceFieldValues) => {
      if (!port.testSource) return;
      const key = id ?? DRAFT_TEST_SCOPE;
      await runPending({
        setPendingKeys,
        key,
        kind: 'test',
        task: async () => {
        const result = draft === undefined ? await port.testSource!(id) : await port.testSource!(id, draft);
        setTestResults((current) => ({ ...current, [key]: result }));
      },
      });
    },
    [port, setPendingKeys],
  );

  return { testResults, test };
}

interface SourceMutationsDeps<TSource extends SourceConfigItem> {
  port: SourceConfigPort<TSource>;
  setSources: SetSources<TSource>;
  setPendingKeys: SetPendingKeys;
}

/** The returned row is the whole truth about its message: without one, an earlier refusal is cleared. */
function replaceSourceRow<TSource extends SourceConfigItem>({ setSources, id, row }: {
  setSources: SetSources<TSource>; id: string; row: Partial<TSource>;
}): void {
  setSources(current => updateSourceById({ list: current, id, patch: { statusMessage: undefined, ...row } as Partial<TSource> }));
}

/** Restore metadata mutations only for hosts implementing their optional port methods. */
function useSourceMetadataMutations<TSource extends SourceConfigItem>({
  port, setSources, setPendingKeys,
}: SourceMutationsDeps<TSource>) {
  const refresh = useCallback(async (id: string) => {
    const refreshSource = port.refreshSource;
    if (!refreshSource) return;
    await runPending({ setPendingKeys, key: id, kind: 'refresh', task: async () => {
      const refreshed = await refreshSource.call(port, id);
      if (refreshed) replaceSourceRow({ setSources, id, row: refreshed });
    } });
  }, [port, setSources, setPendingKeys]);
  const setTrust = useCallback(async (id: string, trust: string) => {
    const updateTrust = port.setTrust;
    if (!updateTrust) return;
    await runPending({ setPendingKeys, key: id, kind: 'trust', task: async () => {
      const updated = await updateTrust.call(port, id, trust);
      if (updated) replaceSourceRow({ setSources, id, row: updated });
    } });
  }, [port, setSources, setPendingKeys]);
  return { refresh, setTrust };
}

/** Runs one port update and reports whether it was stored; a throw is reported, not rethrown. */
async function applySourceUpdate<TSource extends SourceConfigItem>({ port, setSources, id, patch, failureCopy, fallback }: {
  port: SourceConfigPort<TSource>; setSources: SetSources<TSource>; id: string; patch: SourceUpdateInput;
  failureCopy: FailureCopy; fallback: string;
}): Promise<SourceUpdateResult> {
  try {
    const updated = await port.updateSource!(id, patch);
    if (!updated) return { ok: false };
    const { updateError, ...item } = updated;
    replaceSourceRow({ setSources, id, row: item as Partial<TSource> });
    return updateError ? { ok: false, message: updateError } : { ok: true };
  } catch (error) {
    return { ok: false, message: failureCopy({ error, fallback, step: 'Update source', operation: 'sources.update' }) };
  }
}

/** Per-item remove/update/metadata actions, each tracked via `pendingKeys`. */
function useSourceMutations<TSource extends SourceConfigItem>({
  port,
  setSources,
  setPendingKeys,
  setError,
  failureCopy,
  updateFallback,
}: SourceMutationsDeps<TSource> & { setError: (message: string | null) => void; failureCopy: FailureCopy; updateFallback: string }) {
  const remove = useCallback(
    async (id: string) => {
      await runPending({
        setPendingKeys,
        key: id,
        kind: 'remove',
        task: async () => {
          try {
            const ok = await port.removeSource(id);
            if (ok) setSources((current) => removeSourceById({ list: current, id }));
            // A refused removal leaves the card in place, so say why nothing changed.
            setError(ok ? null : REMOVE_FAILED_MESSAGE);
          } catch (error) {
            setError(failureCopy({ error, fallback: REMOVE_FAILED_MESSAGE, step: 'Remove source', operation: 'sources.remove' }));
            throw error;
          }
        },
      });
    },
    [port, setSources, setPendingKeys, setError, failureCopy],
  );

  const update = useCallback(
    async (id: string, patch: SourceUpdateInput): Promise<SourceUpdateResult> => {
      if (!port.updateSource) return { ok: false };
      return runPending({
        setPendingKeys,
        key: id,
        kind: 'update',
        task: async () => applySourceUpdate({ port, setSources, id, patch, failureCopy, fallback: updateFallback }),
      });
    },
    [port, setSources, setPendingKeys, failureCopy, updateFallback],
  );

  const metadata = useSourceMetadataMutations({ port, setSources, setPendingKeys });
  return { remove, update, ...metadata };
}

/**
 * Loads a source list from the injected port and exposes per-item
 * remove/update/test actions, each tracked independently via
 * `pendingKeys` (see `utils/pending-actions.ts`) so one card's in-flight
 * action never disables an unrelated card. `capabilities` is derived from
 * which optional port methods the host actually implements — the React
 * layer never needs a separate set of boolean feature flags to keep in sync
 * with the port.
 */
export function useSourceConfigList<TSource extends SourceConfigItem>(
  params: UseSourceConfigListParams<TSource>,
): SourceConfigListController<TSource> {
  const { port } = params;
  const t = useT();
  const failureCopy = useSourceFailureCopy();
  const { sources, setSources, loading, error, setError, reload } = useSourceListLoader(port, failureCopy);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());
  const { testResults, test } = useSourceTester({ port, setPendingKeys });
  const { remove, update, refresh, setTrust } = useSourceMutations({
    port,
    setSources,
    setPendingKeys,
    setError,
    failureCopy,
    updateFallback: t(UPDATE_FAILED_MESSAGE),
  });

  const addSourceToList = useCallback((source: TSource) => {
    setSources((current) => upsertSourceById({ list: current, next: source }));
  }, [setSources]);

  const capabilities = useMemo<SourceConfigListCapabilities>(
    () => ({
      canTest: Boolean(port.testSource),
      canUpdate: Boolean(port.updateSource),
      canRefresh: Boolean(port.refreshSource),
      canSetTrust: Boolean(port.setTrust),
    }),
    [port],
  );

  const isPending = useCallback((id: string, kind: SourceActionKind) => isActionPending({ pendingKeys, id, kind }), [pendingKeys]);

  return {
    sources,
    loading,
    error: error === null ? null : translateLead({ error, t }),
    pendingKeys,
    testResults,
    capabilities,
    isPending,
    reload,
    addSourceToList,
    remove, refresh, setTrust,
    test,
    update,
  };
}

export type UseWiredSourceConfigListParams<TSource extends SourceConfigItem> = {
  dependencies: SourceConfigDependencies<TSource>;
};

/**
 * Wirer: binds `port` from a host-supplied `dependencies`. Unlike
 * `features/asset-grid/`'s `useWiredAssetGridData`, `dependencies` here has
 * no zero-config default — see `dependencies.ts`'s file-level comment for
 * why a generic `TSource` can't have a synthesizable fallback `createSource`.
 */
export function useWiredSourceConfigList<TSource extends SourceConfigItem>(
  params: UseWiredSourceConfigListParams<TSource>,
): SourceConfigListController<TSource> {
  return useSourceConfigList({ port: params.dependencies.port });
}
