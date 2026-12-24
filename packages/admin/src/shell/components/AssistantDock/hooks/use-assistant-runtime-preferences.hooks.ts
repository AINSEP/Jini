import { useCallback, useMemo } from "react";
import type { FetchQueryAdapter } from "@jini-ai/core/fetch";

import type { AssistantRuntimePreferences } from "../assistant-runtime-preferences.js";
import { useSavedPreference } from "./use-chat-display-preferences.hooks.js";

/** The shape of `assistantRuntimePreferencesPort`; a test passes a fake. */
export interface AssistantRuntimePreferencesPort {
  load(input?: Record<string, never>, options?: Record<string, never>): Promise<AssistantRuntimePreferences>;
  save(input: { next: AssistantRuntimePreferences; previous: AssistantRuntimePreferences }, options?: Record<string, never>): Promise<void>;
  subscribe(input: { listener: () => void }, options?: Record<string, never>): () => void;
}

export interface AssistantRuntimePreferencesController {
  preferences: AssistantRuntimePreferences;
  /** Applies a change at once and saves it for this person; the server reads it at the next run. */
  update: (patch: Partial<AssistantRuntimePreferences>) => void;
  /** The last save failed; the choice still shows until the page reloads. */
  saveFailed: boolean;
}

/**
 * The gear's runtime switches and Reply length choice, live — the optimistic-then-stored flow of
 * {@link useSavedPreference}: a flip shows at once, is saved per person, and a change made elsewhere
 * shows up.
 * `defaults` until the stored values arrive; a failed read keeps them.
 * @param input.namespace - The host's chat-display settings namespace; it scopes the query key.
 * @param input.defaults - The host's default runtime preferences.
 * @param input.useFetchQuery - The host kit's query hook (required; Jini ships no default).
 * @param input.useInvalidate - The host kit's cache-invalidation hook (required).
 * @complexity O(1) per change.
 */
export function useAssistantRuntimePreferences(
  { port, namespace, defaults, useFetchQuery, useInvalidate }: {
    port: AssistantRuntimePreferencesPort; namespace: string; defaults: Readonly<AssistantRuntimePreferences>;
    useFetchQuery: FetchQueryAdapter["useFetchQuery"]; useInvalidate: FetchQueryAdapter["useInvalidate"];
  },
  _options: Record<string, never> = {},
): AssistantRuntimePreferencesController {
  const store = useMemo(() => ({
    load: () => port.load({}, {}),
    // A quick second flip must diff against the last requested values, not a not-yet-re-read copy.
    save: (change: { next: AssistantRuntimePreferences; previous: AssistantRuntimePreferences }) => port.save(change, {}),
    subscribe: (required: { listener: () => void }) => port.subscribe(required, {}),
  }), [port]);
  const { value, change, saveFailed } = useSavedPreference<AssistantRuntimePreferences>({ namespace, name: "assistant-runtime", store, fallback: defaults, useFetchQuery, useInvalidate });
  const update = useCallback((patch: Partial<AssistantRuntimePreferences>) => change((previous) => ({ ...previous, ...patch })), [change]);
  return { preferences: value, update, saveFailed };
}

export type { AssistantRuntimePreferences } from '../assistant-runtime-preferences.js';
