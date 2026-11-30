import type { ComponentType } from "react";

import type { DockConversationTools, DockHeaderProps } from "./DockHeader.js";

/** The slice of the host's wired chat cleanup this header reads (structural: the host injects the
 *  cleanup hook and its panels, so this package carries no edge to the chat package). */
export interface DockChatCleanup {
  readonly listHooks: DockConversationTools["listProps"]["hooks"];
  readonly open: boolean;
  readonly selectedIds: readonly string[];
  readonly select: (required: { ids: string[] }) => void;
  readonly togglePin: (required: { id: string; pinned: boolean }) => void;
  readonly visibleConversations: DockConversationTools["visibleConversations"];
}

/** A host cleanup panel: the settings-dialog half or the chat-list half, both fed the same state. */
export type DockChatCleanupPanel<Cleanup extends DockChatCleanup> = ComponentType<{ cleanup: Cleanup; confirm: DockHeaderProps["conversationDelete"]["confirm"] }>;

/** The host's cleanup hook (`useDockChatCleanup` in the app), called once per dock by `DockChatPane`. */
export type UseDockChatCleanup<Cleanup extends DockChatCleanup> = (required: { t: DockHeaderProps["t"]; locale: string; untitled: string }) => Cleanup;

export interface DockCleanupHeaderProps<Cleanup extends DockChatCleanup> extends Omit<DockHeaderProps, "conversationTools"> {
  readonly DockHeader: ComponentType<DockHeaderProps>;
  /** Required: the dock's one wired cleanup; the More settings dialog reads the same instance. */
  readonly chatCleanup: Cleanup;
  /** The list half: "Delete selected" and "Done" at the foot of the switcher while rows are ticked. */
  readonly ChatCleanupSelectionActions: DockChatCleanupPanel<Cleanup>;
  /** A host wrapper can bind desktop/site routing without replacing the shared cleanup header. */
  readonly creationActions?: DockConversationTools["listProps"]["creationActions"];
}

/**
 * The dock header `DockChatPane` mounts: `@jini-ai/admin`'s `DockHeader` with the P11 chat cleanup
 * fed through its `conversationTools` slot — the switcher gets the cleanup's list hooks, pinning,
 * row ticking and the selection actions at its foot. Delete-selected waits on the same admin
 * confirm dialog as the switcher's own delete.
 *
 * Why nothing beside the switcher: the "Clean up chats" toggle used to sit in the header row as a
 * filled text button among small icons (owner, 2026-11-29). It now lives in the More settings
 * dialog (`DockChatPane`'s `displayExtra`), which is why the cleanup comes in as a shared instance.
 *
 * @returns The Jini header with the cleanup mounted.
 * @complexity O(1) beyond `DockHeader`'s own render.
 */
export function DockCleanupHeader<Cleanup extends DockChatCleanup>({ DockHeader, chatCleanup, ChatCleanupSelectionActions, creationActions, ...header }: DockCleanupHeaderProps<Cleanup>, _optional = {}) {
  const conversationTools: DockConversationTools = {
    listProps: {
      ...(creationActions ? { creationActions } : {}),
      hooks: chatCleanup.listHooks,
      onTogglePin: chatCleanup.togglePin,
      selectable: chatCleanup.open,
      selectedIds: chatCleanup.selectedIds,
      onSelectionChange: chatCleanup.select,
      selectionActions: <ChatCleanupSelectionActions cleanup={chatCleanup} confirm={header.conversationDelete.confirm} />,
    },
    visibleConversations: chatCleanup.visibleConversations,
  };
  return <DockHeader {...header} conversationTools={conversationTools} />;
}
