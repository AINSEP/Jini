import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FetchQueryAdapter } from "@jini-ai/core/fetch";

import type { KitChatPaneProps } from "../../../../react/kit-chat-component-types.js";

export interface ChatDisplayPreferences {
  /** Every tool card, one fold-up line per turn, or only failed calls. */
  toolCalls: NonNullable<KitChatPaneProps["toolCallDisplay"]>;
  /** The "Done · time · cost · total" line under each reply. */
  showUsageLine: boolean;
  /** The model's reasoning, folded where it happened. */
  showThinking: boolean;
}

/** Whether two preference sets say the same thing (lets a host hook drop its optimistic copy). */
export function sameChatDisplay({ a, b }: { a: ChatDisplayPreferences; b: ChatDisplayPreferences }): boolean {
  return a.toolCalls === b.toolCalls && a.showUsageLine === b.showUsageLine && a.showThinking === b.showThinking;
}

export interface ChatDisplayPreferencesPort {
  load(): Promise<ChatDisplayPreferences>;
  save(input: { next: ChatDisplayPreferences; previous: ChatDisplayPreferences }, options?: Record<string, never>): Promise<void>;
  subscribeToSettingsRefresh(input: { listener: () => void }, options?: Record<string, never>): () => void;
}

export interface ChatDisplayPreferencesController {
  preferences: ChatDisplayPreferences;
  /** Applies a change at once and saves it for this operator. */
  update: (patch: Partial<ChatDisplayPreferences>) => void;
  /** The last save failed; the choice still applies until the page reloads. */
  saveFailed: boolean;
}

/** Where one saved, per-person choice lives. Keep the object stable between renders. */
export interface SavedPreferenceStore<T> {
  load: () => Promise<T>;
  save: (change: { next: T; previous: T }) => Promise<void>;
  subscribe: (required: { listener: () => void }) => () => void;
}

/**
 * The optimistic-then-stored flow behind the dock's saved choices. A change shows at once and is
 * saved. When the latest save succeeds, the first read begun after it replaces the optimistic copy
 * whatever it says, so a store that adjusted the value, or a write made elsewhere, is not hidden.
 * A failed save restores the last saved choice and exposes the failure to the dock.
 * @param input.name - The choice's name; with `namespace` it forms the query key.
 * @param input.store - Stable load, save and change-feed functions.
 * @complexity O(1) per change.
 */
export function useSavedPreference<T>(
  { namespace, name, store, fallback, useFetchQuery, useInvalidate }: {
    namespace: string; name: string; store: SavedPreferenceStore<T>; fallback: T;
    useFetchQuery: FetchQueryAdapter["useFetchQuery"]; useInvalidate: FetchQueryAdapter["useInvalidate"];
  },
  _optional: Record<string, never> = {},
): { value: T; change: (edit: (previous: T) => T) => void; saveFailed: boolean } {
  // Stable per namespace, as the module-level key was, so the effects keyed on it do not re-run each render.
  const queryKey = useMemo(() => ["settings", namespace, name], [namespace, name]);
  const scope = useMemo(() => ({
    active: false, requested: null as T | null, request: 0, savedAt: Number.POSITIVE_INFINITY,
  }), [queryKey]);
  const queues = useRef(new Map<string, Promise<T>>());
  const queueKey = JSON.stringify(queryKey);
  const reads = useRef(0);
  const fetchStored = useCallback(async () => {
    reads.current += 1;
    const startedAt = reads.current;
    return { value: await store.load(), startedAt, namespace, name };
  }, [store, namespace, name]);
  const query = useFetchQuery({ key: queryKey, fetch: fetchStored }, { staleTime: 0 });
  const stored = query.data?.namespace === namespace && query.data.name === name ? query.data : undefined;
  const invalidate = useInvalidate();
  const [draft, setDraft] = useState<{ scope: typeof scope; value: T } | null>(null);
  const [failedScope, setFailedScope] = useState<typeof scope | null>(null);
  const optimistic = draft?.scope === scope ? draft.value : null;
  const saveFailed = failedScope === scope;
  const value = optimistic ?? stored?.value ?? fallback;

  useLayoutEffect(() => {
    scope.active = true;
    return () => { scope.active = false; };
  }, [scope]);
  useEffect(() => store.subscribe({ listener: () => invalidate({ key: queryKey }) }), [store, invalidate, queryKey]);
  useEffect(() => {
    if (optimistic !== null && stored && stored.startedAt >= scope.savedAt) {
      scope.requested = null;
      setDraft(null);
    }
  }, [optimistic, stored, scope]);

  const change = useCallback((edit: (previous: T) => T) => {
    if (!scope.active) return;
    // A quick second change must build on the last request, even before its re-read or render.
    const previous = scope.requested ?? value;
    const next = edit(previous);
    scope.requested = next;
    scope.request += 1;
    const request = scope.request;
    scope.savedAt = Number.POSITIVE_INFINITY;
    setDraft({ scope, value: next });
    const settle = (saved: T, failed: boolean) => {
      if (!scope.active || request !== scope.request) return;
      scope.requested = saved;
      scope.savedAt = reads.current + 1;
      setDraft({ scope, value: saved });
      setFailedScope(failed ? scope : null);
      invalidate({ key: queryKey });
    };
    const queue = queues.current;
    // Hosts diff consecutive successful requests. Queue those writes in the same order as the edits.
    // Apply each edit to the last successful write so a rejected change is neither retried
    // implicitly nor treated as already persisted.
    const tail = (queue.get(queueKey) ?? Promise.resolve(previous)).then(async (saved) => {
      const candidate = saved === previous ? next : edit(saved);
      try {
        await store.save({ next: candidate, previous: saved });
      } catch {
        settle(saved, true);
        return saved;
      }
      settle(candidate, false);
      return candidate;
    });
    queue.set(queueKey, tail);
    void tail.finally(() => {
      if (queue.get(queueKey) === tail) queue.delete(queueKey);
    }).catch(() => undefined);
  }, [value, store, invalidate, queryKey, queueKey, scope]);

  return { value, change, saveFailed };
}

/**
 * The dock's Chat settings → Display choices, live. A change applies on the spot (the pane
 * re-renders with the new props, no reload) and is saved per operator through
 * {@link useSavedPreference}, so a later change made elsewhere (another tab's save echoing over the
 * settings feed) shows up again.
 *
 * `defaults` until the stored values arrive; a failed read keeps the defaults.
 * @param input.namespace - The host's settings namespace; it scopes the query key.
 * @param input.defaults - The host's default display choices.
 * @param input.useFetchQuery - The host kit's query hook (required; Jini ships no default).
 * @param input.useInvalidate - The host kit's cache-invalidation hook (required).
 * @complexity O(1) per change.
 */
export function useChatDisplayPreferences(
  { port, namespace, defaults, useFetchQuery, useInvalidate }: {
    port: ChatDisplayPreferencesPort; namespace: string; defaults: Readonly<ChatDisplayPreferences>;
    useFetchQuery: FetchQueryAdapter["useFetchQuery"]; useInvalidate: FetchQueryAdapter["useInvalidate"];
  },
  _optional: Record<string, never> = {},
): ChatDisplayPreferencesController {
  const store = useMemo(() => ({
    load: () => port.load(),
    // A reversal must undo the last requested write, even before its re-read (or React render).
    save: (change: { next: ChatDisplayPreferences; previous: ChatDisplayPreferences }) => port.save(change),
    subscribe: (required: { listener: () => void }) => port.subscribeToSettingsRefresh(required),
  }), [port]);
  const { value, change, saveFailed } = useSavedPreference({ namespace, name: "chat-display", store, fallback: defaults, useFetchQuery, useInvalidate });
  const update = useCallback((patch: Partial<ChatDisplayPreferences>) => change((previous) => ({ ...previous, ...patch })), [change]);
  return { preferences: value, update, saveFailed };
}

export type ChatToolCallDisplay = NonNullable<KitChatPaneProps["toolCallDisplay"]>;
