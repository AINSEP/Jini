import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
 * saved. Once every save has succeeded, the first read begun after that replaces the optimistic copy
 * whatever it says, so a store that adjusted the value, or a write made elsewhere, is not hidden.
 * A failed last save keeps the choice on screen.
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
  // Each read notes when it began, to tell one made after the last save from an older one.
  const fetchStored = useCallback(async () => {
    const startedAt = Date.now();
    return { value: await store.load(), startedAt };
  }, [store]);
  const query = useFetchQuery({ key: queryKey, fetch: fetchStored }, { staleTime: 0 });
  const invalidate = useInvalidate();
  const [optimistic, setOptimistic] = useState<T | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const lastRequested = useRef<T | null>(null);
  const pendingSaves = useRef(0);
  const savedAt = useRef(Number.POSITIVE_INFINITY);
  const value = optimistic ?? query.data?.value ?? fallback;

  useEffect(() => store.subscribe({ listener: () => invalidate({ key: queryKey }) }), [store, invalidate, queryKey]);
  useEffect(() => {
    if (optimistic !== null && query.data && query.data.startedAt >= savedAt.current) {
      lastRequested.current = null;
      setOptimistic(null);
    }
  }, [optimistic, query.data]);

  const change = useCallback((edit: (previous: T) => T) => {
    // A quick second change must build on the last requested value, not a not-yet-re-read one.
    const previous = lastRequested.current ?? value;
    const next = edit(previous);
    lastRequested.current = next;
    pendingSaves.current += 1;
    savedAt.current = Number.POSITIVE_INFINITY;
    setOptimistic(() => next);
    store.save({ next, previous }).then(
      () => {
        pendingSaves.current -= 1;
        if (pendingSaves.current === 0) savedAt.current = Date.now();
        setSaveFailed(false);
        invalidate({ key: queryKey });
      },
      () => {
        pendingSaves.current -= 1;
        setSaveFailed(true);
      },
    );
  }, [value, store, invalidate, queryKey]);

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
