import { withoutUndefined } from '@jini-ai/core/records';
import { errorMessageOf as saveErrorMessage } from '@jini-ai/core/primitives';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnyMediaProvidersPort, MediaProviderCatalogPolicy, MediaProviderFields } from '../../ports.js';
import {
  hasAnyConfiguredProvider,
  hasRecoverableFields,
  isEntryPresent,
  mergeDaemonProviders,
  shouldSyncLocalProvidersToDaemon,
} from '../../rules.js';
import type {
  MediaProviderCredentials,
  MediaProviderMap,
  MediaProvidersLoadState,
  MediaProvidersSaveState,
} from '../../types.js';

/** The operator-editable fields of a provider entry. Server markers
 *  (`apiKeyConfigured`/`apiKeyTail`) are deliberately excluded — they only
 *  ever arrive FROM the daemon, never typed by the operator; see
 *  `MediaProviderCredentials`'s own doc comment for the recoverable-vs-marker
 *  distinction this narrows around. */
export type MediaProviderEditPatch = MediaProviderFields;

export interface UseMediaProvidersTabOptions {
  /** A whole-map `MediaProvidersPort`, or a per-provider `MediaProviderRowsPort` (see `sendProviders`). */
  port: AnyMediaProvidersPort;
  /** Identity rules shared by catalog rows, local edits and daemon responses. Stable while mounted. */
  catalogPolicy: MediaProviderCatalogPolicy;
  /** Host-persisted local edits from before this tab mounted (e.g. the
   *  host's own locally-cached config, read before the daemon round-trip
   *  completes). Defaults to none. Threaded into the initial
   *  daemon-reconciliation merge unchanged, so a first-run migration
   *  (`shouldSyncLocalProvidersToDaemon`) has real local data to detect. */
  initialProviders?: MediaProviderMap | undefined;
}

export interface UseMediaProvidersTabResult {
  /** The full working set: local edits layered over whatever the daemon last
   *  reported. Reflects `initialProviders` until the first load settles. */
  providers: MediaProviderMap;
  load: MediaProvidersLoadState;
  save: MediaProvidersSaveState;
  hasAnyConfigured: boolean;
  /** Provider ids with an edit not yet flushed to the daemon. A `reload()`
   *  preserves exactly these over whatever the server reports for them — see
   *  `mergeDaemonProviders`'s `preserveLocalProviderIds`. */
  pendingProviderIds: ReadonlySet<string>;
  updateProvider: (providerId: string, patch: MediaProviderEditPatch) => void;
  /** Drops the provider entirely (recoverable fields AND server markers) and
   *  immediately persists the removal. Clear is treated as a decisive action
   *  — same as the origin's confirm-then-clear flow — not a pending edit an
   *  operator might still back out of via `reload()`. */
  clearProvider: (providerId: string) => void;
  /** Flushes every current provider to the daemon. */
  saveChanges: () => void;
  /** Re-reads the daemon's copy and reconciles it against local state. */
  reload: () => void;
}

/**
 * Releases the tombstones a successful write carried. The server has now accepted a map without
 * these, so the local absence is no longer a claim waiting to be defended — the daemon agrees.
 * Re-touched ids keep their tombstone: the operator changed their mind mid-flight and this
 * response does not describe that decision.
 */
function releaseAcknowledgedClears({
  cleared,
  clearsInFlight,
  touched,
}: {
  cleared: Set<string>;
  clearsInFlight: readonly string[];
  touched: ReadonlySet<string>;
}): void {
  for (const providerId of clearsInFlight) {
    if (!touched.has(providerId)) cleared.delete(providerId);
  }
}

/** The server's saved map with every provider touched during the flight reset to local truth —
 *  including local deletion (see `flushNow`'s doc comment). Mutates and returns `saved`. */
function overlayTouchedProviders({
  saved,
  local,
  touched,
}: {
  saved: MediaProviderMap;
  local: MediaProviderMap;
  touched: ReadonlySet<string>;
}): MediaProviderMap {
  for (const providerId of touched) {
    const entry = local[providerId];
    if (entry === undefined) delete saved[providerId];
    else saved[providerId] = entry;
  }
  return saved;
}

/** The operator-editable fields of one entry, without server markers; an absent field is left out, so the host keeps it. */
function editableFields({ entry }: { entry: MediaProviderCredentials }): MediaProviderFields {
  return withoutUndefined({ source: { apiKey: entry.apiKey, baseUrl: entry.baseUrl, model: entry.model } });
}

/**
 * Sends one write's worth of changes and resolves the server's resulting map. A whole-map port gets
 * the send-time map, as it always has. A per-provider port gets one batch of explicit changes:
 * a removal for each clear this write carries, and a patch for each pending provider that still
 * has an entry.
 *
 * A provider missing from the local map is NOT removed unless the operator cleared it. Map omission
 * is not evidence of intent to delete: an edit can empty an entry that was never saved, and a map
 * read before another window's save simply never contained that provider. Only an explicit Clear
 * says "delete this one", so only a clear becomes a removal.
 */
async function sendProviders({ port, sent, clears, pending }: {
  port: AnyMediaProvidersPort;
  sent: MediaProviderMap;
  clears: readonly string[];
  pending: readonly string[];
}): Promise<MediaProviderMap> {
  // A whole-map port has no `patchProvider`; `in` narrows the union to the per-provider shape.
  if (!('patchProvider' in port)) return port.saveMediaProviders(sent);
  const patches = pending.flatMap(providerId => {
    const entry = sent[providerId];
    return entry === undefined ? [] : [{ providerId, fields: editableFields({ entry }) }];
  });
  // Nothing changed: the local map is already what the server holds for this write.
  if (clears.length === 0 && patches.length === 0) return sent;
  return port.applyProviderChanges({ removes: clears, patches });
}

/**
 * Owns the tab's async edges: the initial daemon fetch (plus the one-time
 * first-upload migration `shouldSyncLocalProvidersToDaemon` guards), manual
 * reload, per-field edits, clear, and save. Origin: `MediaProvidersSection`'s
 * own `useState`/`useEffect` block in `SettingsDialog.tsx`, split from the
 * App.tsx-level boot migration it used to depend on — ported as a
 * self-contained hook (matches `useProjectLocationsTab`'s convention) so this
 * tab does not need a host-level daemon-config bootstrap to behave correctly.
 *
 * The `null` vs `{}` distinction `mergeDaemonProviders` turns on is preserved
 * end-to-end here: a `null` fetch result renders as `'unreachable'` and never
 * reaches `mergeDaemonProviders` at all (local state is left exactly as it
 * was), while a reached-but-empty `{}` result merges normally and can drop
 * stale local markers. Collapsing the two — e.g. defaulting a `null` result to
 * `{}` before merging — would make a transient daemon blip read as "the
 * server manages nothing" and silently wipe local edits.
 */
function useMediaProviderEdits({ port, catalogPolicy, initialProviders }: UseMediaProvidersTabOptions) {
  const { normalizeMediaProviderMap } = catalogPolicy;
  const [providers, setProviders] = useState<MediaProviderMap>(() => normalizeMediaProviderMap({ providers: initialProviders ?? {} }));
  const [pendingProviderIds, setPendingProviderIds] = useState<ReadonlySet<string>>(() => new Set());
  /** Volatile values async callbacks need at RUN time, not at schedule time —
   *  same convention as `useProjectLocationsTab`'s refs. */
  const portRef = useRef(port);
  portRef.current = port;

  /**
   * The working set, mirrored into refs that update SYNCHRONOUSLY with each
   * mutation rather than at the next render.
   *
   * These are not a render-time convenience here, they are the send-time
   * source of truth: a queued whole-map write builds its payload from
   * `providersRef.current` at the moment it reaches the port (see `flushNow`).
   * Assigning them during render instead would leave a write that is issued in
   * the same tick as an edit sending the map from BEFORE that edit. Every
   * mutation therefore goes through `applyProviders`/`applyPending` — nothing
   * in this hook may call `setProviders`/`setPendingProviderIds` directly.
   */
  const providersRef = useRef(providers);
  const pendingRef = useRef(pendingProviderIds);

  const applyProviders = useCallback((next: MediaProviderMap) => {
    providersRef.current = next;
    setProviders(next);
  }, []);

  const applyPending = useCallback((next: ReadonlySet<string>) => {
    pendingRef.current = next;
    setPendingProviderIds(next);
  }, []);

  /**
   * Provider ids mutated locally since the in-flight write took its payload.
   * Reset at send time by `flushNow`, which then treats exactly these ids as
   * "the server's answer does not describe this one" — see its doc comment.
   */
  const mutatedSinceSend = useRef<Set<string>>(new Set());

  /**
   * Providers cleared locally whose removal the daemon has not confirmed yet.
   *
   * `mutatedSinceSend` protects a clear from the SAVE response. Nothing protected it from the LOAD
   * response, and the two need different mechanisms: a clear is deliberately not a pending edit
   * (see `clearProvider`), so it is absent from `preserveLocalProviderIds`, and `mergeDaemonProviders`
   * cannot preserve an entry that no longer exists locally anyway. The daemon still holds the
   * credential until the write lands, so any reload in that window re-created it from the server's
   * copy and put a cleared credential back on screen. These ids are tombstones: the merge drops
   * them outright, and they are released only when a write that carried the deletion succeeds, or
   * when the clear is rolled back.
   */
  const clearedProviderIds = useRef<Set<string>>(new Set());

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  return { providers, pendingProviderIds, portRef, providersRef, pendingRef, applyProviders, applyPending,
    mutatedSinceSend, clearedProviderIds, alive };
}

type MediaEdits = ReturnType<typeof useMediaProviderEdits>;
type MediaSaveState = (state: MediaProvidersSaveState) => void;
type NormalizeProviders = MediaProviderCatalogPolicy['normalizeMediaProviderMap'];
/**
 * `'abandoned'` is deliberately distinct from `'failed'`, not folded into it.
 * `clearProvider` rolls its optimistic delete back when a save does not
 * succeed — but a write whose component unmounted mid-flight has no state
 * left to roll back, and treating it as a failure would touch a dead tree.
 * An abandoned write must produce no state change at all.
 */
type PersistOutcome =
  | { readonly status: 'saved' }
  | { readonly status: 'failed' }
  | { readonly status: 'abandoned' };

function useFlushMediaProviders({
  portRef, providersRef, pendingRef, applyProviders, applyPending, mutatedSinceSend, clearedProviderIds,
  alive, setSave, normalizeMediaProviderMap,
}: Pick<MediaEdits, 'portRef' | 'providersRef' | 'pendingRef' | 'applyProviders' | 'applyPending' |
  'mutatedSinceSend' | 'clearedProviderIds' | 'alive'> & {
  setSave: MediaSaveState;
  normalizeMediaProviderMap: NormalizeProviders;
}) {
  /**
   * Issues ONE whole-map write and reconciles the server's answer.
   *
   * The payload is read from `providersRef` HERE, not passed in by the caller,
   * because this function may run long after the caller asked for it (see
   * `persist`'s serialization). Building it at send time is what makes waiting
   * safe: a queued write always carries the live working set, never the
   * snapshot that was current when it was requested.
   *
   * On success the server's copy is authoritative for everything this request
   * sent — but NOT for a provider the operator touched while it was in flight.
   * That entry was never in `sent`, so taking the server's value for it would
   * eat the edit, and for a clear would put the credential back on screen. Those
   * ids (`mutatedSinceSend`) keep local truth, including local deletion.
   */
  const flushNow = useCallback(async (): Promise<PersistOutcome> => {
    const sent = providersRef.current;
    mutatedSinceSend.current = new Set();
    // Snapshotted with the payload: exactly the tombstones this write is carrying to the daemon.
    // A clear issued while it is in flight is NOT in here and keeps its tombstone, because this
    // request never told the server about it.
    const clearsInFlight = [...clearedProviderIds.current].filter((providerId) => sent[providerId] === undefined);
    try {
      const saved = await sendProviders({ port: portRef.current, sent, clears: clearsInFlight, pending: [...pendingRef.current] });
      if (!alive.current) return { status: 'abandoned' };
      const touched = mutatedSinceSend.current;
      releaseAcknowledgedClears({ cleared: clearedProviderIds.current, clearsInFlight, touched });
      applyProviders(
        overlayTouchedProviders({ saved: normalizeMediaProviderMap({ providers: saved }), local: providersRef.current, touched }),
      );
      // Everything this write sent is now persisted; only edits made during
      // the flight are still unflushed.
      applyPending(new Set([...pendingRef.current].filter((providerId) => touched.has(providerId))));
      setSave({ status: 'saved' });
      return { status: 'saved' };
    } catch (error: unknown) {
      if (!alive.current) return { status: 'abandoned' };
      setSave({ status: 'save-error', message: saveErrorMessage({ error }) });
      return { status: 'failed' };
    }
  }, [applyProviders, applyPending, normalizeMediaProviderMap, portRef, providersRef, pendingRef, mutatedSinceSend, clearedProviderIds, alive, setSave]);

  return flushNow;
}

function usePersistMediaProviders({ flushNow, setSave }: {
  flushNow: () => Promise<PersistOutcome>;
  setSave: MediaSaveState;
}) {
  /** True while a write is at the port. */
  const writing = useRef(false);
  /** The single coalesced follow-up write requested during that one. */
  const queued = useRef<{ readonly promise: Promise<PersistOutcome>; readonly settle: (outcome: PersistOutcome) => void } | null>(null);

  /**
   * The whole-map contract makes concurrent writes unorderable, so this hook
   * issues at most ONE at a time.
   *
   * `saveMediaProviders` replaces the ENTIRE map and carries no
   * expected-revision (`ports.ts`), so when two writes overlap the daemon keeps
   * whichever it happens to handle LAST — not whichever the operator issued
   * last. A response-side ticket cannot fix that: it only decides which
   * RESPONSE may write UI state, while the losing REQUEST has already rewritten
   * the server. Save-then-Clear could therefore show a cleared credential,
   * report success, and leave the credential intact on the daemon.
   *
   * Serializing removes the precondition instead of guarding the symptom — with
   * one write in flight, request order IS commit order. A second request
   * arriving while one is already queued coalesces into it rather than adding a
   * third round trip, because both would send the same send-time map anyway.
   */
  const persist = useCallback((): Promise<PersistOutcome> => {
    setSave({ status: 'saving' });

    if (writing.current) {
      if (queued.current === null) {
        let settle!: (outcome: PersistOutcome) => void;
        const promise = new Promise<PersistOutcome>((resolve) => {
          settle = resolve;
        });
        queued.current = { promise, settle };
      }
      return queued.current.promise;
    }

    writing.current = true;
    return (async () => {
      try {
        let outcome = await flushNow();
        while (queued.current !== null) {
          const waiter = queued.current;
          queued.current = null;
          outcome = await flushNow();
          waiter.settle(outcome);
        }
        return outcome;
      } finally {
        writing.current = false;
      }
    })();
  }, [flushNow, setSave]);

  return persist;
}

function useLoadMediaProviders({
  port, portRef, providersRef, pendingRef, clearedProviderIds, alive, applyProviders, applyPending,
  normalizeMediaProviderMap, persist, setLoad,
}: Pick<MediaEdits, 'portRef' | 'providersRef' | 'pendingRef' | 'clearedProviderIds' | 'alive' | 'applyProviders' | 'applyPending'> & {
  port: AnyMediaProvidersPort;
  normalizeMediaProviderMap: NormalizeProviders;
  persist: () => Promise<PersistOutcome>;
  setLoad: (state: MediaProvidersLoadState) => void;
}) {
  /** One monotonic ticket for the load edge: a manual `reload()` can be
   *  triggered again before a previous fetch settles, and responses are not
   *  guaranteed to land in send order — only the newest ticket may write
   *  state (same guard as `useExecutionTab`'s detection ticket). */
  const loadTicket = useRef(0);

  const fetchAndReconcile = useCallback(
    (migrateOnFirstUpload: boolean) => {
      loadTicket.current += 1;
      const ticket = loadTicket.current;
      const isCurrent = () => alive.current && loadTicket.current === ticket;
      // Captured for the MIGRATION decision only — `shouldSyncLocalProvidersToDaemon` asks "did the
      // operator already have local data before this fetch answered", which is a question about the
      // pre-fetch state by definition. The MERGE deliberately does not use it: merging a response
      // against a snapshot taken before the request was sent discards every edit made while it was
      // in flight, which is the load-path twin of the whole-map overwrite `persist` serializes to
      // avoid. The merge reads `providersRef.current` at response time instead.
      const localBeforeMerge = providersRef.current;
      setLoad({ status: 'loading' });
      portRef.current.fetchMediaProviders().then((daemonResult) => {
        if (!isCurrent()) return;
        if (daemonResult == null) {
          // Unreachable is a value, not a failure (see this port's doc) —
          // local state is left exactly as it was, never defaulted to {}.
          setLoad({ status: 'unreachable' });
          return;
        }
        const merged = mergeDaemonProviders({ localProviders: providersRef.current, daemonProviders: normalizeMediaProviderMap({ providers: daemonResult }) }, {
          preserveLocalProviderIds: pendingRef.current,
          dropProviderIds: clearedProviderIds.current,
        });
        applyProviders(merged);
        setLoad({ status: 'ok' });
        if (migrateOnFirstUpload && shouldSyncLocalProvidersToDaemon({ localProviders: localBeforeMerge, daemonProviders: daemonResult })) {
          // A per-provider port uploads only pending providers, so the migration marks the ones with
          // something to upload; a whole-map port sends the entire map regardless.
          if ('patchProvider' in portRef.current) {
            const uploadable = Object.keys(merged).filter((providerId) => hasRecoverableFields({ entry: merged[providerId] }));
            applyPending(new Set([...pendingRef.current, ...uploadable]));
          }
          void persist();
        }
      });
    },
    [persist, applyProviders, applyPending, normalizeMediaProviderMap, alive, providersRef, setLoad, portRef, pendingRef, clearedProviderIds],
  );

  useEffect(() => {
    // Mount (or host-supplied port swap): migration is a one-time boot
    // check, matching the origin's App.tsx boot sequence — a manual
    // `reload()` below must not re-trigger it on every click.
    fetchAndReconcile(true);
  }, [port, fetchAndReconcile]);

  const reload = useCallback(() => {
    fetchAndReconcile(false);
  }, [fetchAndReconcile]);

  return reload;
}

function useMediaProviderActions({
  providersRef, pendingRef, applyProviders, applyPending, mutatedSinceSend, clearedProviderIds,
  alive, persist, canonicalMediaProviderId,
}: Pick<MediaEdits, 'providersRef' | 'pendingRef' | 'applyProviders' | 'applyPending' | 'mutatedSinceSend' | 'clearedProviderIds' | 'alive'> & {
  persist: () => Promise<PersistOutcome>;
  canonicalMediaProviderId: MediaProviderCatalogPolicy['canonicalMediaProviderId'];
}) {
  const updateProvider = useCallback(
    (providerId: string, patch: MediaProviderEditPatch) => {
      providerId = canonicalMediaProviderId({ id: providerId });
      const current = providersRef.current;
      const nextEntry: MediaProviderCredentials = { ...(current[providerId] ?? {}), ...patch };
      const nextMap = { ...current };
      if (!isEntryPresent({ entry: nextEntry })) {
        delete nextMap[providerId];
      } else {
        nextMap[providerId] = nextEntry;
      }
      applyProviders(nextMap);
      const currentPending = pendingRef.current;
      if (!currentPending.has(providerId)) applyPending(new Set(currentPending).add(providerId));
      mutatedSinceSend.current.add(providerId);
    },
    [applyProviders, applyPending, canonicalMediaProviderId, providersRef, pendingRef, mutatedSinceSend],
  );

  const clearProvider = useCallback(
    (providerId: string) => {
      providerId = canonicalMediaProviderId({ id: providerId });
      void (async () => {
        const previousEntry = providersRef.current[providerId];
        const next = { ...providersRef.current };
        delete next[providerId];
        applyProviders(next);
        mutatedSinceSend.current.add(providerId);
        clearedProviderIds.current.add(providerId);
        const outcome = await persist();
        // A FAILED save rolls the optimistic clear back so the operator does
        // not lose a credential the daemon never actually dropped — same
        // rollback shape as `useProjectLocationsTab.removeDraft`.
        //
        // The tombstone goes with it. It exists to defend a clear the daemon has not caught up to
        // yet; once the clear is being abandoned there is nothing left to defend, and a tombstone
        // outliving its clear would suppress the provider on every future reload — a resurrection
        // bug traded for a disappearance bug. Released on `abandoned` too: an unmounted tree has no
        // state to reconcile, and this ref does not survive the remount that would need it.
        if (outcome.status !== 'saved') clearedProviderIds.current.delete(providerId);
        if (outcome.status !== 'failed' || !alive.current) return;
        if (previousEntry === undefined) return;
        // Restore ONLY this provider, into whatever the map is NOW. Restoring
        // the whole pre-clear snapshot (as this used to) would silently discard
        // an edit made to a DIFFERENT provider while the save was in flight —
        // the same whole-map-replacement mistake the port makes, repeated
        // locally. And if the operator has since re-entered this provider by
        // hand, their value wins over the rollback.
        if (providersRef.current[providerId] !== undefined) return;
        applyProviders({ ...providersRef.current, [providerId]: previousEntry });
      })();
    },
    [persist, applyProviders, canonicalMediaProviderId, providersRef, mutatedSinceSend, clearedProviderIds, alive],
  );

  const saveChanges = useCallback(() => {
    void persist();
  }, [persist]);

  return { updateProvider, clearProvider, saveChanges };
}

export function useMediaProvidersTab(options: UseMediaProvidersTabOptions): UseMediaProvidersTabResult {
  const { port, catalogPolicy } = options;
  const { normalizeMediaProviderMap, canonicalMediaProviderId } = catalogPolicy;
  const edits = useMediaProviderEdits(options);
  const { providers, pendingProviderIds } = edits;
  const [load, setLoad] = useState<MediaProvidersLoadState>({ status: 'loading' });
  const [save, setSave] = useState<MediaProvidersSaveState>({ status: 'idle' });

  const flushNow = useFlushMediaProviders({ ...edits, setSave, normalizeMediaProviderMap });
  const persist = usePersistMediaProviders({ flushNow, setSave });
  const reload = useLoadMediaProviders({ ...edits, port, normalizeMediaProviderMap, persist, setLoad });
  const { updateProvider, clearProvider, saveChanges } = useMediaProviderActions({ ...edits, persist, canonicalMediaProviderId });
  return {
    providers,
    load,
    save,
    hasAnyConfigured: hasAnyConfiguredProvider({ providers }),
    pendingProviderIds,
    updateProvider,
    clearProvider,
    saveChanges,
    reload,
  };
}
