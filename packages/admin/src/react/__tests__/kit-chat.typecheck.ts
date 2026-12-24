import type * as chatCore from '@jini-ai/chat';
import type * as chatReact from '@jini-ai/chat/react';
import type * as inventory from '@jini-ai/chat/browser/agent-inventory';
import type * as http from '@jini-ai/chat/transports/http';
import type { AdminKitChat, ChatPaneComposerHandle, MessageSaveResult, UseAssistantChats } from '../kit.js';

// Compiled by the admin package's normal tsconfig. All imports are erased, so the
// guard checks the actual package exports without introducing a runtime dependency.
export function bindRealChatExports(
  react: typeof chatReact, core: typeof chatCore, inventoryModule: typeof inventory, transport: typeof http,
): AdminKitChat {
  const { createExtEventRendererRegistry } = react;
  return {
    useT: react.useT,
    createMidRunMessagePoster: react.createMidRunMessagePoster,
    createTypedAnswerPoster: react.createTypedAnswerPoster,
    createA2uiActionPoster: transport.createA2uiActionPoster,
    useFabPosition: react.useFabPosition,
    resolveChatPaneSelection: react.resolveChatPaneSelection,
    conversationTitleForDisplay: core.conversationTitleForDisplay,
    deriveConversationTitle: core.deriveConversationTitle,
    mcpUiSurfaceSlotKey: react.mcpUiSurfaceSlotKey,
    midRunUserMessageSlotKey: react.midRunUserMessageSlotKey,
    MCP_UI_EXT_EVENT_NAME: react.MCP_UI_EXT_EVENT_NAME,
    MID_RUN_USER_MESSAGE_EXT_EVENT_NAME: react.MID_RUN_USER_MESSAGE_EXT_EVENT_NAME,
    SECRET_REDACTED_NOTICE: core.SECRET_REDACTED_NOTICE,
    CREDENTIAL_CARD_GUIDANCE: core.CREDENTIAL_CARD_GUIDANCE,
    isTerminalRunStatus: core.isTerminalRunStatus,
    createExtEventRendererRegistry,
    createLastConversationStore: react.createLastConversationStore,
    createAssistantChatsClient: react.createAssistantChatsClient,
    createAgentInventorySnapshot: inventoryModule.createAgentInventorySnapshot,
    createConditionalHistoryRead: transport.createConditionalHistoryRead,
    createChatAttachmentValidator: transport.createChatAttachmentValidator,
    ChatPane: react.ChatPane,
    ChatSettingsDialog: react.ChatSettingsDialog,
    JiniChatProvider: react.JiniChatProvider,
    ChatDockHeader: react.ChatDockHeader,
    ConversationList: react.ConversationList,
    ChatSettingsSegmented: react.ChatSettingsSegmented,
    McpUiSurfaceCard: react.McpUiSurfaceCard,
    A2uiSurfaceCard: react.A2uiSurfaceCard,
    createDaemonAttachmentUploader: react.createDaemonAttachmentUploader,
  };
}

type Assignable<Expected, Actual extends Expected> = Actual;
export type ChatComposerStopAction = Assignable<chatReact.ChatPaneComposerHandle['stopRun'], ChatPaneComposerHandle['stopRun']>;
export type ChatSaveOutcome = Assignable<chatReact.MessageSaveResult, MessageSaveResult>;
export type LegacyChatSave = Assignable<UseAssistantChats['persistUserTurn'],
  (...args: Parameters<UseAssistantChats['persistUserTurn']>) => Promise<void>>;
