/**
 * @file The dock half of "Open conversation": applies `?conversation=<id>` by selecting an EXISTING
 * conversation the signed-in owner can already list. Why: a link must never create a conversation,
 * send a message or start a run, so admission is the owner-scoped list read (not `select`, which
 * returns void), a transient fetch error is not proof the conversation is gone, and a missing one
 * clears only the configured conversation query key from the URL (keeping `tab`) with a plain notice.
 */
import { useEffect, useRef } from "react";

export const CONVERSATION_GONE_KEY = "This conversation is no longer available." as const;

export type DeepLinkChats = Readonly<{ select: (required: { id: string }, optional?: Record<string, never>) => void }>;
export type DeepLinkPorts = Readonly<{
  /** Resolves true/false for an owner-visible conversation; REJECTS on a transient failure (never treated as absence). */
  lookupConversation: (required: { id: string }) => Promise<boolean>;
  replaceQuery: (required: { query: URLSearchParams }) => void;
  notify: (required: { key: typeof CONVERSATION_GONE_KEY }) => void;
  openDock: () => void;
}>;

/**
 * Authorized-detail URL builder for a routine's conversation. Why: a routine row links to the
 * conversation its run produced; the link only carries the id. Whether the owner may open it is
 * decided when the dock applies the link (`useApplyConversationDeepLink`), never by this builder.
 * The host supplies its route and query key; identifiers remain one encoded query value.
 */
export function createConversationLinkBuilder({ routePath, queryKey }: {
  routePath: string; queryKey: string;
}, _optional: Record<string, never> = {}) {
  return function useConversationLinkBuilder(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    return {
      hrefFor: ({ conversationId }: { conversationId: string }, _optional: Record<string, never> = {}) =>
        `${routePath}?${encodeURIComponent(queryKey)}=${encodeURIComponent(conversationId)}`,
    };
  };
}

/**
 * Production admission uses the current owner-scoped list read. Why: a link must never create a
 * conversation, send a message or start a run. Lookup errors propagate so a transient failure is
 * never mistaken for absence. The host supplies the authenticated list, not a global chat client.
 */
export function createOwnedConversationLookup({ listConversations }: {
  listConversations: (required: Record<string, never>, optional?: Record<string, never>) => Promise<readonly { id: string }[]>;
}, _optional: Record<string, never> = {}): DeepLinkPorts["lookupConversation"] {
  return async ({ id }: { id: string }, _optional: Record<string, never> = {}) =>
    (await listConversations({}, {})).some((conversation) => conversation.id === id);
}

export function useApplyConversationDeepLink({ query, chats, lookupConversation, replaceQuery, notify, openDock, principalId, queryKey = "conversation" }: DeepLinkPorts & {
  query: URLSearchParams | null; chats: DeepLinkChats; principalId: string; queryKey?: string;
}, _optional: Record<string, never> = {}): void {
  const conversationId = query?.get(queryKey) ?? null;
  // Latest ports without re-running the effect on every render: only the id, query key or principal restarts a lookup.
  const latest = useRef({ query, chats, lookupConversation, replaceQuery, notify, openDock });
  latest.current = { query, chats, lookupConversation, replaceQuery, notify, openDock };
  useEffect(() => {
    if (conversationId === null || conversationId === "" || principalId === "") return undefined;
    let current = true; // fences a lookup that resolves after the link or principal changed
    void (async () => {
      const ports = latest.current;
      // A non-empty conversation id came from this render's query, which cannot be null.
      const lookupQuery = ports.query!;
      let found: boolean;
      try { found = await ports.lookupConversation({ id: conversationId }); } catch { return; }
      if (!current) return;
      if (found) { ports.openDock(); latest.current.chats.select({ id: conversationId }, {}); return; }
      const next = new URLSearchParams(lookupQuery);
      next.delete(queryKey);
      ports.notify({ key: CONVERSATION_GONE_KEY });
      ports.replaceQuery({ query: next });
    })();
    return () => { current = false; };
  }, [conversationId, principalId, queryKey]);
}

/**
 * The browser `replaceQuery` port for {@link useApplyConversationDeepLink}: swaps the current URL's query in
 * place (`history.replaceState`, keeping its state), so the consumed deep-link parameter leaves no history entry.
 * @complexity O(q) in the query length.
 */
export function replaceBrowserQuery({ query }: { query: URLSearchParams }, _optional: Record<string, never> = {}): void {
  const url = new URL(window.location.href);
  url.search = query.toString();
  window.history.replaceState(window.history.state, "", url);
}
