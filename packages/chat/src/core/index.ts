/**
 * @jini-ai/chat/core — framework-free chat vocabulary and pure parsers.
 * No React, DOM/browser globals, Node built-ins or product-package imports (extraction-plan §12
 * C2/C3). Hosts can implement the transport port without importing a browser component graph.
 */
export * from './events.js';
/** Deprecated re-export: import these from `@jini-ai/core/contracts/site/chat-core`; removed at the next major. */
export type { AgentEvent, ToolResultMediaBlock } from "@jini-ai/core/contracts/site/chat-core";
export * from './messages.js';
export * from './conversation-title.js';
export * from './partial-json.js';
export * from './tool-events.js';
export { failedToolCallCount } from './failed-tool-calls.js';
export * from './tool-output.js';
export * from './tool-call-detail.js';
export * from './transport.js';
export * from './tools.js';
export * from './todos.js';
export * from './question-form.js';
export * from './util/index.js';
export * from './transcript.js';
export * from './continue-notices.js';
export * from './run-activity.js';
export * from './slow-run-notice.js';
export * from './claimed-surface.js';
export * from './surface-expiry.js';
export { SURFACE_EXCHANGE_META } from './surface-recovery.js';
export * from './assistant-content.js';
export * from './compact-events.js';
export { HISTORY_COMPACTION_INFO } from './history-compaction.js';
/** Chat-pane capability manifest. Generic agent-control vocabulary, markup and projections are
 * owned by @jini-ai/agentic; import them there so non-chat callers stay independent of chat. */
export { CHAT_CAPABILITIES } from './agentic/chat-capabilities.js';
/**
 * Durable chat history — the storage-neutral `ChatHistoryStore` port and the local title
 * heuristic. Types and pure functions only, so this package stays framework-free and
 * `runtime: universal`; the SQLite implementation lives in `@jini-ai/chat/store/sqlite`'s `chat-history`
 * module, and a host binds it to its own authentication.
 */
export type * from '@jini-ai/chat/store';
export * from './persistence/title.js';


export { recoveredRunEvents } from './durable-projection.js';

export {
  composerHistoryKeyAction,
  createComposerHistoryState,
  mergeComposerHistory,
  normalizeComposerHistory,
  transitionComposerHistory,
} from './composer-history.js';
export type { ComposerHistoryKeyInput, ComposerHistoryState, ComposerHistoryStoragePort } from './composer-history.js';

export * from './user-text-redaction.js';
export * from './history-tool-metadata.js';
export { turnUsage, conversationUsage, replySegments, isReplyBoundary, MID_RUN_USER_MESSAGE_EVENT_NAME, type ChatUsageSummary } from './turn-usage.js';
export { formatUsageCost } from './usage-format.js';

export * from './accepted-input.js';
export { joinMessageOrigins, type ChatMessageOrigin, type ChatInputProvenance } from './message-origin.js';
export * from './question-answer.js';

export { checkpointIntervalMs, checkpointProgress } from './checkpoint-interval.js';

export { persistableMessages } from "./assistant-client/messages.js";

export { historyForTranscript } from "./assistant-client/transport-prompt.js";

export { buildForkSeed, ForkMessageError, isForkSeed, planMessageFork, type ForkLimits, type ForkSummaryPort } from './fork-from-message.js';
export { streamScreenFences, type ScreenCheckpoint, type ScreenEvent } from './screen-fences.js';
export { createScreenPreference, type ScreenSettingStorage } from './screen-setting.js';
