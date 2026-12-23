import { useCallback, useMemo } from "react";
import type { FetchQueryAdapter } from "@jini-ai/core/fetch";

import { DEFAULT_CHAT_AGENT_PLUGINS, type ChatAgentPlugins } from "../chat-agent-plugin-preferences.js";
import { useSavedPreference } from "./use-chat-display-preferences.hooks.js";

/** The shape of `chatAgentPluginsPreferencePort`; a test passes a fake. */
export interface ChatAgentPluginsPort {
  load(input?: Record<string, never>, options?: Record<string, never>): Promise<ChatAgentPlugins>;
  save(input: { next: ChatAgentPlugins; previous: ChatAgentPlugins }, options?: Record<string, never>): Promise<void>;
  subscribe(input: { listener: () => void }, options?: Record<string, never>): () => void;
}

export interface ChatAgentPluginsController {
  mode: ChatAgentPlugins;
  /** Applies a choice at once (Off hides the "Using" chip) and saves it for this person. */
  update: (mode: ChatAgentPlugins) => void;
  /** The last save failed; the choice still applies until the page reloads. */
  saveFailed: boolean;
}

/**
 * The gear's Agent plugins choice, live — the optimistic-then-stored flow of
 * {@link useSavedPreference}: a choice applies on the spot, is saved per person, and a change made
 * elsewhere shows up again.
 * {@link DEFAULT_CHAT_AGENT_PLUGINS} until the stored value arrives; a failed read keeps it.
 * @param input.namespace - The host's chat-display settings namespace; it scopes the query key.
 * @param input.useFetchQuery - The host kit's query hook (required; Jini ships no default).
 * @param input.useInvalidate - The host kit's cache-invalidation hook (required).
 * @complexity O(1) per change.
 */
export function useChatAgentPlugins(
  { port, namespace, useFetchQuery, useInvalidate }: {
    port: ChatAgentPluginsPort; namespace: string;
    useFetchQuery: FetchQueryAdapter["useFetchQuery"]; useInvalidate: FetchQueryAdapter["useInvalidate"];
  },
  _options: Record<string, never> = {},
): ChatAgentPluginsController {
  const store = useMemo(() => ({
    load: () => port.load({}, {}),
    // A quick second choice must diff against the last requested one, not a not-yet-re-read value.
    save: (change: { next: ChatAgentPlugins; previous: ChatAgentPlugins }) => port.save(change, {}),
    subscribe: (required: { listener: () => void }) => port.subscribe(required, {}),
  }), [port]);
  const { value, change, saveFailed } = useSavedPreference<ChatAgentPlugins>({ namespace, name: "agent-plugins", store, fallback: DEFAULT_CHAT_AGENT_PLUGINS, useFetchQuery, useInvalidate });
  const update = useCallback((next: ChatAgentPlugins) => change(() => next), [change]);
  return { mode: value, update, saveFailed };
}
