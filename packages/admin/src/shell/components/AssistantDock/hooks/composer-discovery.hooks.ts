import { useCallback, useEffect, useRef, useState } from "react";
import type { ComposerDiscoveryOutcome, ComposerDiscoverySelection } from "../../../../react/kit.js";
import type { useAdminBootScope } from "../../../lib/admin-boot-scope.js";
import { resolveComposerDiscoveryOutcome, type ResolveComposerDiscoveryOutcomeDeps } from "../../../../screens/plugins/resolve-composer-discovery-outcome.js";
import { emptyComposerCapabilityProjection, projectComposerCapabilities, type ComposerCapability, type ComposerCapabilityProjection, type ComposerCapabilitySource } from "../../../../screens/plugins/composer-capabilities.js";

type CatalogState = {
  scope: ReturnType<typeof useAdminBootScope>["queryScope"];
  projection: ComposerCapabilityProjection;
  failure?: { error: unknown } | undefined;
};
type CatalogSetter = React.Dispatch<React.SetStateAction<CatalogState>>;

function createComposerReload(
  { installed, state, queryScope, setCatalog, createBundledSource, reportFailure }: {
    installed: ReturnType<Parameters<typeof useComposerCapabilities>[0]["createInstalledSource"]>;
    createBundledSource: () => ComposerCapabilitySource;
    reportFailure: (error: unknown) => void;
    state: { cancelled: boolean; generation: number };
    queryScope: CatalogState["scope"];
    setCatalog: CatalogSetter;
  },
) {
  let lastRows = new Map<string, readonly ComposerCapability[]>();
  let shown = "";
  /** Reproject only current work; an unchanged catalog retains its React state identity.
   * A failed source keeps its last visible rows. */
  return async (_required = {}, { force = false } = {}) => {
    const current = ++state.generation;
    const isCurrent = () => !state.cancelled && current === state.generation;
    let failure: CatalogState["failure"];
    const readRows = new Map(lastRows);
    const withFallback = (source: ComposerCapabilitySource): ComposerCapabilitySource => ({
      id: source.id,
      async list() {
        try {
          const rows = await source.list({ throwOnFailure: true });
          readRows.set(source.id, rows);
          return rows;
        } catch (error) {
          if (isCurrent()) {
            reportFailure(error);
            failure = { error };
          }
          return lastRows.get(source.id) ?? [];
        }
      },
    });
    try {
      const sources = [createBundledSource(), {
        id: installed.id,
        list: () => installed.reload({}, installed.supportsFailureReporting ? { force, throwOnFailure: true } : { force }),
      }].map(withFallback);
      const projection = await projectComposerCapabilities({ sources });
      if (!isCurrent()) return;
      lastRows = readRows;
      // An unchanged catalog keeps its state, so refreshes do not re-render the dock. JSON drops
      // `resolve`; every source's binding is derived from the serialized fields (item id).
      const next = JSON.stringify([...projection.byItemId.values()]);
      const changed = next !== shown;
      shown = next;
      setCatalog(previous => catalogAfterRead({ previous, queryScope, projection, failure, changed }));
    } catch (error) {
      if (!isCurrent()) return;
      reportFailure(error);
      setCatalog(previous => ({
        scope: queryScope,
        projection: previous.scope === queryScope ? previous.projection : emptyComposerCapabilityProjection(),
        failure: { error },
      }));
    }
  };
}

function catalogAfterRead({ previous, queryScope, projection, failure, changed }: {
  previous: CatalogState; queryScope: CatalogState["scope"]; projection: ComposerCapabilityProjection;
  failure: CatalogState["failure"]; changed: boolean;
}): CatalogState {
  if (changed || previous.scope !== queryScope) return { scope: queryScope, projection, failure };
  if (previous.failure || failure) return { ...previous, failure };
  return previous;
}

export function watchComposerCapabilities(
  { queryScope, setCatalog, createInstalledSource, createBundledSource, reportFailure, deps, window, document, skillsChangedEvent, getAssistantDockOpen, subscribeToAssistantDock }: {
    createInstalledSource: Parameters<typeof useComposerCapabilities>[0]["createInstalledSource"];
    createBundledSource: () => ComposerCapabilitySource;
    reportFailure: (error: unknown) => void;
    deps: Parameters<typeof useComposerCapabilities>[0]["deps"];
    window: Pick<Window, "addEventListener" | "removeEventListener">;
    document: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
    skillsChangedEvent: string;
    getAssistantDockOpen: () => boolean;
    subscribeToAssistantDock: (listener: () => void) => () => void;
    queryScope: ReturnType<typeof useAdminBootScope>["queryScope"]; setCatalog: CatalogSetter },
  { retryRef }: { retryRef?: { current: (() => Promise<void>) | undefined } } = {},
): () => void {
  // One source per authenticated boot scope and document (same-origin site/API, fixed workspace).
  // No module singleton can retain another user's installed capabilities.
  const installed = createInstalledSource();
  const state = { cancelled: false, generation: 0 };
  let stopPolling = () => {};
  const reload = createComposerReload({ installed, state, queryScope, setCatalog, createBundledSource, reportFailure });
  if (retryRef) retryRef.current = () => reload({}, { force: true });
  void reload();
  const refreshVisible = () => {
    if (document.visibilityState !== "hidden") void reload();
  };
  // Polling belongs to the dock's visible lifetime, including an unfocused visible window.
  const syncPolling = (_required = {}, _options = {}) => {
    stopPolling();
    if (getAssistantDockOpen() && document.visibilityState !== "hidden") {
      stopPolling = deps.startVisibleInterval({ tick: () => { void reload(); }, periodMs: 60_000 });
    }
  };
  const visibilityChanged = () => { syncPolling(); refreshVisible(); };
  const skillsChanged = () => { void reload({}, { force: true }); };
  const stopDockSubscription = subscribeToAssistantDock(() => {
    syncPolling();
    if (getAssistantDockOpen()) refreshVisible();
  });
  syncPolling();
  window.addEventListener(skillsChangedEvent, skillsChanged);
  window.addEventListener("focus", refreshVisible);
  document.addEventListener("visibilitychange", visibilityChanged);
  return () => {
    state.cancelled = true;
    if (retryRef) retryRef.current = undefined;
    stopPolling();
    stopDockSubscription();
    window.removeEventListener(skillsChangedEvent, skillsChanged);
    window.removeEventListener("focus", refreshVisible);
    document.removeEventListener("visibilitychange", visibilityChanged);
  };
}

export interface UseComposerCapabilities {
  /** The composer's discovery catalog — see {@link useComposerCapabilities}'s own doc for what
   *  feeds it and why it starts empty. */
  composerCapabilities: ComposerCapabilityProjection;
  composerCatalogFailure?: { error: unknown; retry: () => Promise<void> | undefined };
}

/**
 * Projects the composer's discovery catalog (debate 2, "Composer slash commands") from the bundled,
 * compile-time source and installed skills, refreshed on open, changes, focus and visibility,
 * plus a conditional check every 60 seconds while the dock is open and the document visible. Split out of
 * `AssistantDock` (2026-08-14 DI migration pass) for the same reason the three hooks above it were:
 * per `INFO.md`'s Components rule 3, any hook doing DOM/IO work gets an injectable seam on
 * `AssistantDockProps`, defaulted to this real implementation — see `AssistantDock.tsx` for the
 * wiring.
 *
 * The raw tool catalog is deliberately NOT in the source list: the menu's job is to let a user point
 * the assistant at a Skill or Agent Plugin whose instructions it should follow, not to hand it a raw
 * tool name (the assistant already picks its own tools once it understands the goal). The ~25 live
 * tool rows that source contributed were also structurally inert — every capability it produces
 * carried no `resolve`, so selecting one did nothing. The unused source and its dedicated tests
 * were removed after confirming that no production code imports them.
 *
 * Starts empty while asynchronous sources load; stale responses are discarded. Installed-source
 * failures leave bundled commands available. The raw tool catalog is intentionally excluded.
 *
 * @returns `composerCapabilities` — the resolved projection, or the empty one before it settles.
 * @complexity O(n) time/space per refresh for n capabilities; at most one pending ordinary check.
 * @example
 * const { composerCapabilities } = useComposerCapabilities();
 */
export function useComposerCapabilities(
  { useBootScopeHook, createInstalledSource, createBundledSource, reportFailure, deps, window, document, skillsChangedEvent, getAssistantDockOpen, subscribeToAssistantDock }: {
    useBootScopeHook: typeof useAdminBootScope;
    createInstalledSource: () => ComposerCapabilitySource & { reload(required: Record<string, never>, optional: { force: boolean; throwOnFailure?: boolean }): ReturnType<ComposerCapabilitySource["list"]> };
    createBundledSource: () => ComposerCapabilitySource;
    deps: { startVisibleInterval: (required: { tick: () => void; periodMs: number }) => () => void };
    window: Pick<Window, "addEventListener" | "removeEventListener">;
    document: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
    skillsChangedEvent: string;
    getAssistantDockOpen: () => boolean;
    subscribeToAssistantDock: (listener: () => void) => () => void;
    reportFailure: (error: unknown) => void;
  },
  _optional: Record<string, never> = {},
): UseComposerCapabilities {
  const { queryScope, checking } = useBootScopeHook();
  const [catalog, setCatalog] = useState<CatalogState>(() => ({ scope: queryScope, projection: emptyComposerCapabilityProjection() }));
  const retryRef = useRef<(() => Promise<void>) | undefined>(undefined);

  useEffect(() => {
    if (checking) return undefined;
    return watchComposerCapabilities({ queryScope, setCatalog, createInstalledSource, createBundledSource, reportFailure, deps, window, document, skillsChangedEvent, getAssistantDockOpen, subscribeToAssistantDock }, { retryRef });
  }, [queryScope, checking, createInstalledSource, createBundledSource, reportFailure, deps, window, document, skillsChangedEvent, getAssistantDockOpen, subscribeToAssistantDock]);

  if (catalog.scope !== queryScope || checking) return { composerCapabilities: emptyComposerCapabilityProjection() };
  return {
    composerCapabilities: catalog.projection,
    ...(catalog.failure ? { composerCatalogFailure: { error: catalog.failure.error, retry: () => retryRef.current?.() } } : {}),
  };
}

/**
 * Wraps {@link resolveComposerDiscoveryOutcome} as the `onDiscoverySelect` callback
 * `AssistantDock.tsx` passes to `<ChatPane composerSlots={...}>`. Pure derivation/wiring, not I/O
 * of its own — `navigate` is a synchronous client-side route change (already a plain import, not a
 * seam anywhere else in this file), and `callAllowlistedTool` is supplied by the caller (the same
 * `mcpUiToolCaller` singleton registered for MCP-UI surfaces), so this hook has nothing of its own
 * to inject; no `INFO.md` rule-3 seam.
 *
 * @param input.composerCapabilities - {@link UseComposerCapabilities.composerCapabilities} — the
 *   live discovery-catalog projection.
 * @param input.callAllowlistedTool - {@link ResolveComposerDiscoveryOutcomeDeps.callAllowlistedTool}.
 * @param input.addPluginRef - {@link ResolveComposerDiscoveryOutcomeDeps.addPluginRef}.
 * @returns The memoized `onDiscoverySelect` callback.
 * @example
 * const handleComposerDiscoverySelect = useComposerDiscoverySelect({
 *   composerCapabilities,
 *   callAllowlistedTool: mcpUiToolCaller,
 *   addPluginRef,
 * });
 */
export function useComposerDiscoverySelect(
  { composerCapabilities, callAllowlistedTool, navigate, resolveRoute, loadSkillDraft, ...optional }: {
    navigate: ResolveComposerDiscoveryOutcomeDeps["navigate"];
    resolveRoute: ResolveComposerDiscoveryOutcomeDeps["resolveRoute"];
    loadSkillDraft: ResolveComposerDiscoveryOutcomeDeps["loadSkillDraft"];
    composerCapabilities: ComposerCapabilityProjection;
    callAllowlistedTool: ResolveComposerDiscoveryOutcomeDeps["callAllowlistedTool"];
    addPluginRef?: ResolveComposerDiscoveryOutcomeDeps["addPluginRef"];
    skillsAvailable?: boolean;
    addSkill?: ResolveComposerDiscoveryOutcomeDeps["addSkill"];
    readDraft?: ResolveComposerDiscoveryOutcomeDeps["readDraft"];
  },
  _optional: Record<string, never> = {},
): (selection: ComposerDiscoverySelection) => Promise<ComposerDiscoveryOutcome | void> {
  const { addPluginRef, skillsAvailable, addSkill, readDraft } = optional;
  return useCallback(
    (selection: ComposerDiscoverySelection) =>
      resolveComposerDiscoveryOutcome(selection, {
        capabilities: composerCapabilities,
        navigate,
        resolveRoute,
        loadSkillDraft,
        callAllowlistedTool,
        ...optional,
      }),
    [composerCapabilities, callAllowlistedTool, addPluginRef, skillsAvailable, addSkill, readDraft, navigate, resolveRoute, loadSkillDraft],
  );
}

