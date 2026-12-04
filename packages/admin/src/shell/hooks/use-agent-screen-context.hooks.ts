import { useLayoutEffect, useRef } from "react";

import {
  publishAgentScreenEntry,
  publishAgentScreenRoute,
  type AgentScreenContextStore,
  type AgentScreenEditorDetails,
  type AgentScreenEntry,
  type AgentScreenRoute,
} from "../lib/agent-screen-context.js";

/**
 * Publishes the operator's current route for the assistant (`lib/agent-screen-context.ts`) while the
 * caller is mounted. Called once, from `App.tsx`.
 *
 * Effect deps are route primitives, not the object, so a caller building the object inline does
 * not republish on every render.
 */
export function useAgentScreenRoute(
  { path, section, view, navigationKey }: AgentScreenRoute,
  { store }: { store?: AgentScreenContextStore } = {},
): void {
  useLayoutEffect(() => {
    const route = { path, section, view, navigationKey };
    return store ? store.publishRoute(route) : publishAgentScreenRoute(route);
  }, [path, section, view, navigationKey, store]);
}

/**
 * Publishes the entry an editor has open (`lib/agent-screen-context.ts`) while the editor is mounted,
 * and clears it on unmount so a list screen never reports the entry the operator just left.
 *
 * @param required.entry - The loaded entry, or `null` while it is still loading (or failed to load) — nothing
 *   is published then, so the assistant is told the section without a guessed entry.
 */
export function useAgentScreenEntry(
  { entry, readEditor }: { entry: AgentScreenEntry | null; readEditor?: () => AgentScreenEditorDetails | undefined },
  options: { store: AgentScreenContextStore; route: AgentScreenRoute } | Record<string, never> = {},
): void {
  const { kind, id, title, slug, status }: Partial<AgentScreenEntry> = entry ?? {};
  const { store, route } = options;
  const { path, section, view, navigationKey }: Partial<AgentScreenRoute> = route ?? {};
  const reader = useRef(readEditor);
  useLayoutEffect(() => { reader.current = readEditor; }, [readEditor]);
  useLayoutEffect(() => {
    if (kind === undefined || id === undefined || title === undefined) return undefined;
    const current = {
      kind,
      id,
      title,
      ...(slug === undefined ? {} : { slug }),
      ...(status === undefined ? {} : { status }),
    };
    if (!store) return publishAgentScreenEntry(current);
    if (path === undefined || section === undefined || view === undefined) return undefined;
    const address = { path, section, view, navigationKey };
    return store.publishEntry({ entry: current, route: address, readEditor: () => reader.current?.() });
  }, [kind, id, title, slug, status, store, path, section, view, navigationKey]);
}
