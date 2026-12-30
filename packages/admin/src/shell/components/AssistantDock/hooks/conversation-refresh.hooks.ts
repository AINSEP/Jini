import { useMemo } from "react";
import type { AssistantChatsPort } from "../../../hooks/assistant-chats-port.hooks.js";

/** Binds the selected admin chat's existing loader and browser event ports; Jini owns refresh and disposal.
 * The host passes its chats port (the loader it binds for the dock). */
export function useConversationRefreshSignal(
  { conversationId, port }: { conversationId: string | null; port: Pick<AssistantChatsPort, "loadMessages" | "subscribeMessages"> },
  { visibility = document, focus = window }: { visibility?: EventTarget & { readonly visibilityState: string }; focus?: EventTarget } = {},
) {
  return useMemo(() => {
    if (!conversationId) return undefined;
    const subscribe = port.subscribeMessages && (({ onChange }: { onChange: () => void }) => port.subscribeMessages!({ conversationId, onChange }));
    return { loadMessages: () => port.loadMessages({ conversationId }), ...(subscribe ? { subscribe } : {}), visibility, focus };
  }, [conversationId, port, visibility, focus]);
}
