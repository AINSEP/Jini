/**
 * @jini-ai/chat/react — headless hooks, presentational components and slots over framework-free
 * chat/core vocabulary. Every export is explicit: adding or renaming a name here is a public API
 * review, so internal module exports cannot silently become public. Do not use export *.
 */
// The chat-pane feature renders this glyph set; a consumer composing the same surface needs the same icons.
export { Icon } from './components/Icon.js';
export type { IconName } from './components/Icon.js';
export { ChatSettingsDialog } from './components/ChatSettingsDialog.js';
export { ChatSettingsSegmented } from './components/ChatSettingsSegmented.js';
export { useChatSettingsDialog } from './components/ChatSettingsDialog.hooks.js';
export type { ChatAlwaysOnPort, ChatApprovalCardsPort, ChatHistoryCompactionPort, ChatMemoryPort, ChatMultipleAgentsPort, ChatPermissionsPort, ChatSettingsHostSwitch, ChatSettingsHostTab, ChatSettingsSection, ChatSettingsTab, ChatStopOnExitPort } from './components/ChatSettingsDialog.hooks.js';
export { HISTORY_COMPACTION_INFO } from '../core/history-compaction.js';
// ChatTransport is a framework-free port owned by chat/core. This compatibility re-export
// preserves existing imports; new hosts should import the port from chat/core directly.
export type {
  ChatMessageOrigin,
  ChatTransport,
  DuplicateRunSettlement,
  FeedbackChange,
  OnFeedback,
  ReattachRunOptions,
  RunContext,
  RunHandlers,
  StartRunInput,
  TurnTerminalEvent,
  UserTextRedaction,
} from '../core/index.js';
export { joinMessageOrigins } from '../core/index.js';
export {
  RendererRegistry,
} from './artifact-types.js';
export type {
  ArtifactFile,
  ArtifactRenderContext,
  ArtifactRenderMatch,
  ArtifactRenderer,
} from './artifact-types.js';
export type {
  AgentOption,
  AgentSelection,
  AnalyticsAdapter,
  AnnotationAdapter,
  AttachmentTraySlot,
  ComposerDiscoveryArgument,
  ComposerDiscoveryGroup,
  ComposerDiscoveryItem,
  ComposerDiscoveryOutcome,
  ComposerDiscoverySelection,
  ComposerPlusItem,
  ComposerPlusRow,
  ComposerSlots,
  FilePreviewSlot,
  I18nAdapter,
  MentionResult,
  MentionSource,
  ModelAgentPickerSlot,
  ProjectContextValue,
} from './slots.js';
export {
  createToolRendererRegistry,
  clearToolRenderers,
  registerToolRenderer,
} from './tool-renderer-registry.js';
export type {
  ToolRendererRegistry,
  ToolRenderer,
} from './tool-renderer-registry.js';
export {
  createExtEventRendererRegistry,
  clearExtEventRenderers,
  extEventSlot,
  getExtEventRenderer,
  registerExtEventRenderer,
} from './ext-event-renderer-registry.js';
export type {
  ExtEventRendererRegistry,
  ExtEventRenderProps,
  ExtEventRenderer,
  ExtEventRendererOptions,
  ExtEventSlotKey,
} from './ext-event-renderer-registry.js';

// `features/model-picker/` (REF-001 Step B, 2026-08-05): NOT re-exported here. It was, on the
// theory in the comment this replaced — "an independent slice... for a consumer that wants
// everything from one barrel" — but that consumer never existed. Checked twice, once before and
// once after the 2026-08-05 BYOK restructure of this directory: zero imports of any of its 27
// symbols anywhere in this monorepo's other packages, Jini's own examples/, or the one real
// external host consuming this package via a `file:` dependency, and zero internal use from
// `ChatPane`'s own composition. Every apparent
// name-collision hit (`AgentDefinition`, `AgentDiagnostic`, `CredentialStatus`, `ModelOption`,
// `ModelProvider`, `matchesModelQuery`) traced back to an unrelated same-named symbol native to
// `@jini-ai/protocol`/`@jini-ai/agent-runtime` or a same-named local helper in `@jini-ai/ui` — not
// this package's re-export. See ADS-memory/reports/refactor/2026-08-05-ref-001-steps-bcd-proposal.md
// §2.4 for the full trace and §9 for the re-confirmation against the post-BYOK tree.
//
// The unused feature was deleted on 2026-10-02 after re-confirming that no import or export
// outside its own tests reached it. Model/provider selection belongs to the host-injected
// `ModelAgentPickerSlot`, not chat's domain. A future standalone picker needs a real consumer
// and an explicit API decision (its own subpath, most likely, following Step C's pattern)
// instead of a standing "just in case" export nobody asked for.
export {
  AgentRuntimePicker,
  CHAT_PANE_AGENT_TOOLS,
  ChatPane,
  createDaemonAttachmentUploader,
  createDaemonChatPaneProps,
  createDaemonRuntimeAccess,
  createMcpUiToolCaller,
  createMidRunMessagePoster,
  createTypedAnswerPoster,
  defaultChatPaneSelection,
  orderChatPaneAgents,
  resolveChatPaneSelection,
  resolveChatPaneReadiness,
  useChatPane,
  useChatPaneAgentControl,
  useChatPaneRuntimeInventory,
  useChatPaneWorkingDirectory,
} from './features/chat-pane/index.js';
export type {
  AgentRuntimePickerProps,
  ByokRuntimeSummary,
  ChatPaneActivity,
  ChatPaneAgent,
  ChatPaneAgentBridgeAccess,
  ChatPaneAgentControlOptions,
  ChatPaneAgentOption,
  ChatPaneAgentSelection,
  ChatPaneAgentToolAction,
  ChatPaneAttachmentUploadOptions,
  ChatPaneComposerHandle,
  ChatPaneControlProp,
  ChatPaneProps,
  ChatPaneReadiness,
  ChatPaneReadinessReason,
  ChatPaneRunContext,
  ChatPaneRunContextInput,
  ChatPaneRuntimeAccess,
  ChatPaneVariant,
  ChatPaneWorkingDirectoryAccess,
  CreateDaemonAttachmentUploaderOptions,
  CreateDaemonChatPanePropsOptions,
  DaemonChatPaneProps,
  DaemonConnection,
  DaemonRequestError,
  CreateMcpUiToolCallerOptions,
  CreateMidRunMessagePosterOptions,
  CreateTypedAnswerPosterOptions,
  DeliverMidRunMessage,
  DeliverTypedAnswer,
  McpUiToolCallRequest,
  MidRunMessageDelivery,
  RuntimePickerPlacement,
  TypedAnswerDelivery,
  TypedAnswerNotice,
  UseChatPaneAgentControlOptions,
  UseChatPaneOptions,
  UseChatPaneResult,
  UseChatPaneRuntimeInventoryOptions,
  UseChatPaneRuntimeInventoryResult,
  UseChatPaneWorkingDirectoryOptions,
  UseChatPaneWorkingDirectoryResult,
} from './features/chat-pane/index.js';

export { availableMessageId } from './hooks/available-message-id.js';
export { preparedQueueText } from './hooks/prepared-queue-text.js';

export {
  useRunStream,
} from './hooks/useRunStream.js';
export type {
  RunStreamState,
  RunStreamStatus,
  StartRunOptions,
  UseRunStreamResult,
  UseRunStreamOptions,
} from './hooks/useRunStream.js';
export {
  useConversation,
} from './hooks/useConversation.js';
export type {
  SendMessageOptions,
  UseConversationOptions,
  UseConversationResult,
} from './hooks/useConversation.js';
export {
  useComposer,
} from './hooks/useComposer.js';
export type {
  ComposerDraftPersistence,
  ComposerPageLifecycle,
  MentionPopoverState,
  UseComposerOptions,
  UseComposerResult,
} from './hooks/useComposer.js';
export type { ComposerDraftSnapshot, TrustedComposerDraftStorage } from './hooks/composer-draft-storage.js';
export {
  useToolTimeline,
} from './hooks/useToolTimeline.js';
export type {
  ToolTimelineRow,
  UseToolTimelineOptions,
  UseToolTimelineResult,
} from './hooks/useToolTimeline.js';
export {
  useExtEventGroups,
} from './hooks/useExtEventGroups.js';
export type {
  ExtEventGroup,
} from './hooks/useExtEventGroups.js';
export {
  SYSTEM_SURFACE_EXPIRY_CLOCK,
  useSurfaceExpiry,
} from './hooks/useSurfaceExpiry.js';
export type {
  SurfaceExpiryClock,
} from './hooks/useSurfaceExpiry.js';
export {
  usePinnedTodos,
} from './hooks/usePinnedTodos.js';
export type {
  UsePinnedTodosResult,
} from './hooks/usePinnedTodos.js';
export {
  parseSubmittedAnswers,
  useQuestionForms,
} from './hooks/useQuestionForms.js';
export type {
  ParsedQuestionForm,
  QuestionFormAnswers,
  UseQuestionFormsResult,
} from './hooks/useQuestionForms.js';
export {
  useArtifactStream,
} from './hooks/useArtifactStream.js';
export type {
  ArtifactStreamItem,
  UseArtifactStreamResult,
} from './hooks/useArtifactStream.js';
export {
  CHAT_FAB_DRAG_THRESHOLD_PX,
  CHAT_FAB_EDGE_MARGIN_PX,
  clampChatFabToViewport,
  useChatFabDrag,
} from './hooks/useChatFabDrag.js';
export type {
  ChatFabPosition,
  UseChatFabDragResult,
} from './hooks/useChatFabDrag.js';
export {
  useT,
  useI18n,
  useAnalytics,
  useProjectContext,
  useChatTransport,
  useChatObserver,
  useArtifactRegistry,
} from './hooks/context.js';

/**
 * REF-001 Step D (2026-08-05): both newly public. `ChatPane`'s own composition already depended
 * on both — `useLatestOperation` for the "only the newest attempt may write state" guard every
 * async hook in this package needs, `definedProps` for collapsing `exactOptionalPropertyTypes`
 * prop-forwarding ternaries — which was itself the finding: a consumer building an equivalent
 * custom async hook or an equivalent prop-forwarding composition could not reach either one, so
 * `ChatPane` was doing something the published API didn't let anyone else do. Both are general
 * building blocks with no `ChatPane`-specific coupling (see each module's own doc), not composition
 * internals, so exporting them is a surface completion, not a leak. See
 * `scripts/check-chatpane-public-surface.ts` (R10) and
 * ADS-memory/reports/refactor/2026-08-05-ref-001-steps-bcd-proposal.md §9.
 */
export {
  normalizeOperationError,
  useLatestOperation,
} from './hooks/useLatestOperation.js';
export type {
  LatestOperation,
  OperationToken,
} from './hooks/useLatestOperation.js';
export { definedProps } from './util/defined-props.js';
export type { DefinedProps } from './util/defined-props.js';

/**
 * Public for the same R10 reason: `ChatPane`'s card actions add a server error's incident id to its
 * words with this, and a host building its own MCP-UI tool caller needs the same wording.
 */
export { withErrorReference } from '../core/error-reference.js';

/**
 * Newly public for the same R10 reason as `definedProps`/`useLatestOperation` above:
 * `ChatPane`'s `composerHandle.insertText` (see `types.ts`'s `ChatPaneComposerHandle`) joins
 * inserted text onto the existing draft with `appendComposerDiscovery` — the same joining rule the
 * "+" discovery menu's own `insertText` items use, so a host writing into the draft from outside
 * `ChatPane`'s props gets the identical, already-established behavior rather than inventing a
 * second concatenation rule. Zero `ChatPane`-specific coupling (it operates on a plain draft string
 * and an insertion string), so a consumer assembling an equivalent external-insertion feature faced
 * the same problem and could not previously reach this solution either.
 */
export { appendComposerDiscovery } from './components/composer-discovery.js';

/**
 * REF-001 §10 (2026-08-05): newly public, same reasoning as `definedProps`/`useLatestOperation`
 * above. `MessageRow.tsx` (itself public) depends on `interleaveMessageBlocks` to reconstruct an
 * assistant message's original event order — text and tool cards interleaved where they actually
 * happened — from `ChatMessage.content` + `ChatMessage.events` (see `message-blocks.ts`'s own
 * module doc for why this needs computing at all, and when it refuses rather than guesses). Zero
 * `ChatPane`-specific coupling: it operates on core `AgentEvent`/message vocabulary, not anything
 * `ChatPane`-shaped. A consumer building an equivalent custom message-row component, with its own
 * tool-timeline data, faced the identical interleaving problem and could not reach this solution —
 * the same API-gap finding as §9.2, just found one hop further out by §10's transitive-reach trace
 * rather than by `ChatPane`'s own direct imports. See
 * ADS-memory/reports/refactor/2026-08-05-ref-001-steps-bcd-proposal.md §10.2: this export closes
 * the one live instance §10 found of R10's documented transitive-reach scope limit.
 */
export { interleaveMessageBlocks } from './message-blocks.js';
export type { MessageBlock } from './message-blocks.js';
/** Transcript display modes for tool calls (`ChatPaneProps.toolCallDisplay`, 2026-10-11) — public so
 * a custom message row can apply the same show / collapsed / hidden rules to its own blocks. */
export { applyToolCallDisplay, isFailedToolRow, summarizeToolGroup, toolGroupLabel, toolRowsForDisplay } from './tool-call-display.js';
export type { ToolCallDisplay, ToolDisplayRow, ToolGroupSummary } from './tool-call-display.js';

export { TodoCard } from './components/TodoCard.js';
export type { TodoCardProps } from './components/TodoCard.js';
/**
 * The conversation switcher — new / select / delete / search / rename-on-double-click. Storage
 * agnostic: it takes data plus callbacks, so a host backs it with `@jini-ai/chat/store/sqlite`'s
 * `ChatHistoryStore`, an HTTP endpoint, or a plain array. Drop it into `ChatPane`'s
 * `leadingAccessory` slot; it needs no changes to `ChatPane` itself.
 */
export { ConversationList, defaultConversationListHooks } from './components/ConversationList.js';
export { ConversationTitle, ConversationTitleEditor } from './components/ConversationTitleEditor.js';
export type { ConversationTitleProps, ConversationTitleEditorProps } from './components/ConversationTitleEditor.js';
export { ChatDockHeader } from './components/ChatDockHeader.js';
export type { ChatDockHeaderProps } from './components/ChatDockHeader.js';
export type { ConversationListProps, ConversationListItem, ConversationCreationActions } from './components/ConversationList.js';
/**
 * The conversation an operator last had open, per caller identity — so a host's switcher lands
 * back on it after a reload instead of an empty new chat. See the module doc for the contract.
 */
export { createLastConversationStore, LAST_CONVERSATION_STORAGE_PREFIX } from './hooks/last-conversation-store.js';
export type { LastConversationStorage, LastConversationStore } from './hooks/last-conversation-store.js';
export { ToolCard } from './components/ToolCard.js';
export type { ToolCardProps } from './components/ToolCard.js';
export { A2uiSurfaceCard } from './components/A2uiSurfaceCard.js';
// `A2uiAgentActionOutcome` is public on `A2uiSurfaceCardProps.onAgentAction`'s return type but was
// not itself exported, so a host implementing that handler had no way to name its own return type.
export type { A2uiAgentActionOutcome, A2uiSurfaceCardProps } from './components/A2uiSurfaceCard.js';
/**
 * Moved from `@jini-ai/ui`'s `react/mcp-ui/` 2026-08-03 (see `McpUiSurfaceCard.tsx`'s own file
 * doc) — the same `kind: 'ext'` extensibility seam as `A2uiSurfaceCard` above, just for MCP-UI
 * resources instead of A2UI surfaces.
 */
export { McpUiSurfaceCard, mcpUiSurfaceSlotKey, registerMcpUiSurfaceRenderer, MCP_UI_EXT_EVENT_NAME } from './components/McpUiSurfaceCard.js';
export type { McpUiSurfaceCardProps } from './components/McpUiSurfaceCard.js';
/** A message sent mid-run (`ChatPane`'s `deliverMidRunMessage`), drawn as a user bubble inside the running turn. */
export { MidRunUserMessage, midRunUserMessageSlotKey, registerMidRunUserMessageRenderer, MID_RUN_USER_MESSAGE_EXT_EVENT_NAME } from './components/MidRunUserMessage.js';
export { ExtEventErrorBoundary } from './components/ExtEventErrorBoundary.js';
export type { ExtEventErrorBoundaryProps } from './components/ExtEventErrorBoundary.js';
export { QuestionForm } from './components/QuestionForm.js';
export type { QuestionFormProps, QuestionFormHandle, QuestionFormFileSubmission } from './components/QuestionForm.js';
export { ApprovalCard, type ApprovalCardProps } from './components/ApprovalCard.js';
export { QuestionsPanel } from './components/QuestionsPanel.js';
export type { QuestionsPanelProps } from './components/QuestionsPanel.js';
export { NextStepActions } from './components/NextStepActions.js';
export type { NextStepAction, NextStepActionsProps } from './components/NextStepActions.js';
export { Markdown } from './components/Markdown.js';
export type { MarkdownProps } from './components/Markdown.js';
export { currentOrigin, isOwnLinkHref } from './components/own-link.js';
export { RunFileActionsContext, type RunFileActions } from './components/run-file-links.js';
export { MessageRow } from './components/MessageRow.js';
export type { MessageRowProps } from './components/MessageRow.js';
export { MessageList } from './components/MessageList.js';
export type { MessageListProps } from './components/MessageList.js';
export { Composer } from './components/Composer.js';
export type { ComposerProps } from './components/Composer.js';
export { AttachmentTray } from './components/AttachmentTray.js';
export type { AttachmentTrayProps } from './components/AttachmentTray.js';
export { ChatFab } from './components/ChatFab.js';
export type { ChatFabProps } from './components/ChatFab.js';
export { JiniChatProvider, useJiniChatSlots, useOnFeedback } from './components/JiniChatProvider.js';
export type { JiniChatProviderProps, JiniChatSlots } from './components/JiniChatProvider.js';

/**
 * Agent bridge — the browser half of daemon-relayed frontend control.
 *
 * Lives here rather than in an example because a consumer cannot copy-paste its way to a
 * transport: this is the piece that makes `ChatPaneAgentBridgeAccess` satisfiable at all.
 *
 * The DOM page driver lives in `@jini-ai/agentic/dom`; hosts bind it through the bridge's `page` port.
 */
export { createFrontendSessionBridge } from './agent-bridge/create-frontend-session-bridge.js';
export { createFrontendNavigationGuard } from '../embed-widget/browser/frontend-session-bridge.js';
export type {
  FrontendSessionBridge,
  FrontendNavigationGuard,
  FrontendSessionBridgeArgs,
  FrontendSessionBridgeOptions,
} from '../embed-widget/browser/frontend-session-bridge.js';

export { createBrowserComposerHistoryStorage } from './hooks/composer-history-storage.js';
export { createBrowserChatQueueStorage, type ChatQueueStoragePort } from './features/chat-pane/hooks/queue-storage.js';
export { createChatQueueMemory, type ChatQueueMemory } from './features/chat-pane/hooks/queue-memory.js';
export type { ComposerHistoryStoragePort } from '../core/composer-history.js';

// ChatPane consumers share the same redaction and draft/preview state owners.
export { SECRET_REDACTED_NOTICE, redactUserText } from '../core/user-text-redaction.js';
export type { UserTextRedactionOptions } from '../core/user-text-redaction.js';
export { useUserTextGuard } from './hooks/useUserTextGuard.js';
export { cacheAttachmentPreviewSource } from './hooks/attachment-preview-cache.js';
export { readCachedAttachmentBatchId, writeCachedAttachmentBatchId } from './hooks/composer-draft-cache.js';

export { createAssistantChatsClient } from "./hooks/assistant-chats.js";
export { pickNewestIdleConversation, type PickConversation } from "./hooks/pick-conversation.js";
export type { AssistantChatsPort, AssistantChatsClientPorts, AssistantChatsClient, UseAssistantChats, UseAssistantChatsOptions, MessageSaveResult, MessageSaveReport } from "./hooks/assistant-chats-contracts.js";

export { useFabPosition } from "./hooks/fab-position.js";
export type { FabPositionInput, FabPositionResult } from "./hooks/fab-position.js";

// ChatPane consumers can compose the same accepted-input, run-state and plugin-usage behavior.
export type { ChatMessage } from '../core/messages.js';
export { isTerminalRunStatus } from '../core/messages.js';
export { AGENT_PLUGIN_STATE_CHANGED, readAgentPluginChatState, writeAgentPluginChatState } from '../core/agent-plugin-chat-state.js';
export type { AgentPluginUsage, AgentPluginUsage as Usage } from '../core/agent-plugin-chat-state.js';
export { acceptedInputEvent, acceptedInputUserEvent, projectAcceptedInputEvents } from '../core/accepted-input.js';
export type { AcceptedChatInput } from '../core/accepted-input.js';
export { acceptedInputsFromMessages } from '../core/accepted-input.js';
export { joinInputProvenance } from '../core/message-origin.js';
export type { ChatInputProvenance } from '../core/message-origin.js';
export { humanizeToolName, isAwaitingAnswer } from '../core/run-activity.js';
export { createFrontendRequestCaller } from './features/chat-pane/create-frontend-request-caller.js';
export type { FrontendRequestCallerRequired, FrontendRequestInput } from './features/chat-pane/create-frontend-request-caller.js';

// Consumers can name the recovery metadata accepted by the shared tool caller.
export type { SurfaceRecoveryInfo } from '../core/surface-recovery.js';

// Hosts bind the rich-surface implementations (MCP-UI iframe host, interactive registry, WebMCP probe) once, at the React root.
export { ChatSurfacesProvider, useChatSurfaces, McpUiHost } from './surfaces.js';
export type {
  ChatChartDrawOutcome,
  ChatSurfaces,
  ExpectChartDraw,
  McpUiHostProps,
  ChatSurfaceComponentEntry,
  ChatSurfaceRegistry,
  AgentModelContextToolRegistration,
  AgentModelContextLike,
} from './surfaces.js';

// Hosts implement this to let the frontend session bridge forward page-control requests.
export type { ChatPagePort } from '../core/page-port.js';

export type { ConversationListHooks } from './components/ConversationList.js';
export { ChatCleanupDialog } from './components/ChatCleanupDialog.js';

// Public transport composition used by ChatPane; host I/O remains injected.
export { createAssistantTransportClient } from '../core/assistant-client/transport.js';
export type { AssistantTransportOptions, AssistantTransportPorts } from '../core/assistant-client/transport.js';
export { useChatPaneTransport } from './features/chat-pane/hooks/useChatPaneTransport.hooks.js';
export type { ChatPaneTransportInput } from './features/chat-pane/hooks/useChatPaneTransport.hooks.js';
export type { ChatPersonalCliToolsPort } from './components/PersonalCliToolsSwitch.hooks.js';

export { useForkFromMessage } from './hooks/fork-from-message.js';
export { useAgentPermissions } from './hooks/useAgentPermissions.js';
export type { AgentPermissionsController, AgentPermissionsPolicy, AgentPermissionsStore, UseAgentPermissionsOptions } from './hooks/useAgentPermissions.js';
export * from './screens.js';
export { ReplyProvider, SavedScreen, type ReplyScreens } from './components/ReplyScreen.js';
