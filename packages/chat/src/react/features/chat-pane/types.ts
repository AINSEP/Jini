import type { ByokRuntimeSummary } from './byok-runtime-types.js';
import type { ChatInputProvenance, ChatMessageOrigin } from '../../../core/message-origin.js';
import type { ChatPaneTransportInput, useChatPaneTransport } from './hooks/useChatPaneTransport.hooks.js';
import type { ChatPaneReadiness } from './readiness.js';
import type { useQueuedMessages } from './hooks/useQueuedMessages.hooks.js';
import type { Logger } from '@jini-ai/core/primitives';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { useAgentHandle } from '@jini-ai/ui';
import type { useT } from '../../hooks/context.js';
import type { useComposerHandlePublisher } from './components/ChatPane.js';
import type { useChatPaneTranscriptProps } from './components/ChatPaneLayout.js';
import type { useChatPaneSurface } from './hooks/useChatPaneSurface.hooks.js';
import type { useMissingControlWarning } from './hooks/useMissingControlWarning.hooks.js';
import type { useChatPaneComposerPlaceholder } from './hooks/useChatPaneComposerPlaceholder.hooks.js';
import type { useChatPaneRuntimeInventory } from './hooks/useChatPaneRuntimeInventory.hooks.js';
import type { useChatPane } from './hooks/useChatPane.hooks.js';
import type { useChatPaneAgentControl } from './hooks/useChatPaneAgentControl.hooks.js';
import type { useChatPaneFileDrop } from './hooks/useChatPaneFileDrop.hooks.js';
import type { useChatPaneControlsHeight } from './hooks/useChatPaneControlsHeight.hooks.js';
import type { useChatPaneSuggestion } from './hooks/useChatPaneSuggestion.hooks.js';
import type { useChatPaneNewTabLinks } from './hooks/useChatPaneNewTabLinks.hooks.js';
import type { SurfaceEmission } from '@jini-ai/core';
import type { UserTextRedactionOptions } from '../../../core/user-text-redaction.js';
import type { ModelSource, NativeToolPolicyInput } from '@jini-ai/core/contracts/agents';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import type { ChatAttachment, ChatMessage } from '@jini-ai/chat';

import type { ComposerSlots } from '../../slots.js';
import type { ToolCallDisplay } from '../../tool-call-display.js';
import type { MessageListProps } from '../../components/MessageList.js';
import type { ComposerHistoryStoragePort } from '../../../core/composer-history.js';
import type { ChatTransport, RunContext } from '@jini-ai/chat';

export interface ChatPaneAgentOption {
  id: string;
  label: string;
  identityKind?: 'concrete' | 'alias' | 'routing-mode';
  resolvedId?: string;
  /** Model-specific levels; absent inherits the runtime vocabulary, empty narrows it to nothing (formerly Default) and hides the effort control. */
  reasoning?: readonly ChatPaneAgentOption[];
  /** The level this model runs at when no effort is named; the picker preselects it. */
  defaultReasoning?: string;
}

/**
 * Browser-safe runtime inventory consumed by the chat pane. This is
 * structurally compatible with the daemon's `AgentSummary` DTO without
 * coupling the React package to `@jini-ai/http-kit`.
 */
export interface ChatPaneAgent {
  /** Read cached models now and refresh while the host finishes its background probe. */
  discoveryPending?: boolean;
  id: string;
  name: string;
  available?: boolean;
  /** Set to list a retired runtime in the picker, shown with this reason and not selectable. Omit to keep it hidden. */
  retiredReason?: string;
  version?: string | null;
  authStatus?: 'ok' | 'missing' | 'unknown';
  models?: readonly ChatPaneAgentOption[];
  modelCatalog?: {
    source: ModelSource;
    freshness: 'fresh' | 'stale' | 'offline-fallback';
    fetchedAt: string;
    expiresAt: string;
    coverage: 'account' | 'provider' | 'configured' | 'observed';
    launchFingerprint: string;
  };
  /** Require the person to pick a model when the host has no concrete default. */
  requireExplicitModelChoice?: boolean;
  defaultModelResolution?:
    | { status: 'resolved'; id: string; selectionId?: string; source: string; resolvedAt: string; launchFingerprint: string }
    | { status: 'unresolved'; selectionId?: string; reason: string };
  reasoningOptions?: readonly ChatPaneAgentOption[];
  /** The level a run gets when no effort is named and the model names none; preselected. */
  defaultReasoning?: string;
  /** Effort lives in model IDs for these runtimes, so no independent control is offered. */
  reasoningInModelId?: { levels: readonly ChatPaneAgentOption[] };
  supportsCustomModel?: boolean;
  supportsConcreteModelSelection?: boolean;
  diagnostic?: string;
  /**
   * Whether this runtime can receive external MCP servers (host/Jini tools) at all — mirrors
   * `@jini-ai/http-kit`'s `AgentSummary.supportsTools`, itself derived from
   * `@jini-ai/agent-runtime`'s `runtimeSupportsExternalTools(def)`. `AgentRuntimePicker` reads this
   * to show a "No tools" badge; `undefined` (a host on an older wire payload) is treated the same
   * as `true` — no badge — since there is no signal either way.
   */
  supportsTools?: boolean;
  /** Native OFF switches can be enforced and audited; absence fails closed when limits exist. */
  supportsNativeToolAccess?: boolean;
  fullCliAccessOnly?: boolean;
  fullCliAccessNote?: string;
}

export interface ChatPaneAgentSelection {
  agentId: string;
  model?: string;
  reasoning?: string;
}

/** Host I/O effects used by the package-owned runtime inventory controller. */
export interface ChatPaneRuntimeAccess {
  /** `options.fresh: true` means "bypass any host cache and ask the daemon". Optional: hosts without
   * a cache may ignore it. */
  listAgents: (options?: { fresh?: boolean }) => Promise<readonly ChatPaneAgent[]>;
  /** Earliest time a cached inventory read can refresh (epoch ms); read after listAgents settles.
   * Pending retries honor this deadline so a remounted pane does not spend its retry budget on
   * cached answers. Omit for hosts without a cooldown. Example: () => cachedInventory.expiresAt. */
  getAgentsRefreshAt?: () => number | undefined;
  rescanAgents: () => Promise<readonly ChatPaneAgent[]>;
  daemonOnline: () => Promise<boolean>;
}

/** The host-wired props whose absence hides a `ChatPane` control. */
export type ChatPaneControlProp = 'runtimeAccess' | 'uploadAttachments' | 'workingDirectoryAccess' | 'composerSlots';

export type ChatPaneActivity = 'unavailable' | 'ready' | 'queued' | 'streaming' | 'failed';
export type ChatPaneVariant = 'workspace' | 'embed';
export type RuntimePickerPlacement = 'up' | 'down';

/**
 * Native filesystem operations used by {@link ChatPane} to implement its
 * working-directory picker. The host provides effects only; current state,
 * recent-folder UI, validation, cancellation, and errors remain package-owned.
 *
 * @example
 * ```tsx
 * <ChatPane
 *   initialWorkingDirectory="/work/example"
 *   onChangeWorkingDirectory={(directory) => console.log(directory)}
 *   workingDirectoryAccess={desktopBridge}
 * />
 * ```
 */
export interface ChatPaneWorkingDirectoryAccess {
  /** Canonicalizes a trusted host-declared initial directory when supported. */
  normalizeWorkingDirectory?: (directory: string) => Promise<string | null>;
  /** Opens a native folder dialog and returns null when the user cancels. */
  pickWorkingDirectory: (currentDirectory?: string) => Promise<string | null>;
  /** Reads most-recently-used folders in most-recent-first order. */
  recentDirectories: () => Promise<readonly string[]>;
  /** Checks whether a selected or recent directory still exists. */
  directoryExists: (directory: string) => Promise<boolean>;
}

/** One daemon-relayed capability invocation the pane must execute and answer. */
export interface ChatPaneAgentToolAction {
  readonly invocationId: string;
  readonly capabilityId: string;
  readonly input: Record<string, unknown>;
}

/**
 * Host-supplied channel connecting this pane instance to a daemon-side transport (HTTP route, MCP
 * stdio server) that cannot reach browser state directly. `subscribe` is called once while agent
 * control is enabled; the host pushes each relayed action through its callback and the pane answers
 * via `respondSuccess`/`respondError`. Omit entirely to run WebMCP-only (no daemon relay).
 */
export interface ChatPaneAgentBridgeAccess {
  /** Starts listening for relayed actions; returns an unsubscribe function. */
  subscribe: (onAction: (action: ChatPaneAgentToolAction) => void) => () => void;
  respondSuccess: (invocationId: string, output: unknown) => Promise<void>;
  respondError: (invocationId: string, message: string) => Promise<void>;
}

/** Enables the chat pane's agent-control surface (`@jini-ai/chat`'s `CHAT_CAPABILITIES`). */
export interface ChatPaneAgentControlOptions {
  /** Defaults to `false` — agent control is opt-in. */
  enabled?: boolean;
  /** Wires the daemon-relayed transports (HTTP route table, MCP stdio server) in addition to in-page WebMCP. */
  bridgeAccess?: ChatPaneAgentBridgeAccess;
  /**
   * Register these tools with the in-page WebMCP surface (`document.modelContext`). Defaults to
   * `false`, and that default is a security position rather than caution.
   *
   * The daemon-relayed channel routes every call through `ToolExecutor` — policy, confirmation,
   * timeout, audit. A WebMCP call cannot: it originates inside the page from a browser-native
   * caller, with no run and no principal to authorize against, so there is nothing for the gate to
   * decide on and no run to attribute the action to. Routing it through the daemon would mean
   * inventing both, which is worse than not gating — an invented principal is a gate that says yes.
   *
   * So a host that turns this on is accepting that anything able to reach `document.modelContext`
   * — a browser extension, another script on the page — can drive this pane ungated. That is a
   * legitimate choice for a trusted first-party surface and a bad one for a page hosting untrusted
   * content, which is exactly why it has to be the host's call and not a default.
   */
  webmcp?: boolean;
}

export interface ChatPaneRunContextInput extends ChatInputProvenance {
  prompt: string;
  selection: ChatPaneAgentSelection;
  workingDirectory: string | null;
  /**
   * `'composer'` when the person typed and sent these words; `'programmatic'` when code wrote or
   * sent any of them. The pane always sets it; treat an absent value as `'programmatic'`. Optional
   * only so hosts that build this input themselves keep compiling.
   */
  origin?: ChatMessageOrigin;
}

export type ChatPaneRunContext =
  | RunContext
  | ((input: ChatPaneRunContextInput) => RunContext | undefined);

/**
 * Imperative access to the composer's draft text and the current run — published on `composerHandle.current` by
 * `ChatPane` itself once mounted (`null` before mount and after unmount).
 */
export interface ChatPaneComposerHandle {
  /**
   * Appends `text` to whatever the operator has already typed (same joining rule the "+" discovery
   * menu's `insertText` items use — see `appendComposerDiscovery`), rather than replacing the draft
   * outright. This is the seam for a host that needs to write into the draft AFTER first render —
   * `initialDraft` only seeds the very first one and cannot be written to again, and `ChatPane`
   * exposes no other prop for pushing text into an in-progress draft from outside.
   */
  insertText: (text: string) => void;
  /**
   * `insertText` for dictation the person started: the draft keeps its origin instead of becoming
   * `'programmatic'`. Never use it for text code chose.
   */
  insertDictation?: (text: string) => void;
  /** Stage directory references without changing the text draft. */
  addFolders: (input: { folders: readonly string[] }, options?: {}) => void;
  /**
   * Stops the current run exactly as the composer's Stop button does, so queued messages behave the
   * same way too. Does nothing when no run is active. Call it before unmounting the pane.
   */
  stopRun: () => void;
}

/**
 * What happened to text typed while the running agent waits on a question (see
 * {@link ChatPaneProps.deliverTypedAnswer}): `'delivered'` — the question took it as its answer;
 * `'not-pending'` — nothing is waiting any more (already answered, expired, or never open);
 * `'failed'` — the host could not tell (network error, unexpected status).
 */
export type TypedAnswerDelivery = 'delivered' | 'not-pending' | 'failed';

/** Why the pane did not send a typed answer — shown to the human until the next send or reset. */
export type TypedAnswerNotice = 'failed';

/**
 * Delivers text typed into the composer to the question the running agent is waiting on.
 *
 * Carries `toolName`, the host's question tool id, so the pane routes typed text here only while a
 * card raised by THAT tool is open — any other pending card (a confirm, an approval) still queues the
 * text behind the run. One value, so the tool the pane waits on and the tool the answer is posted to
 * cannot drift apart; `createTypedAnswerPoster` sets it.
 */
export type DeliverTypedAnswer = ((input: { text: string }) => Promise<TypedAnswerDelivery>) & {
  readonly toolName: string;
};

/**
 * What happened to a message sent while a run streams (see {@link ChatPaneProps.deliverMidRunMessage}):
 * `{delivery:'delivered', id}` — accepted by the live agent; keep the local copy until an id-matched
 * consumed event. Legacy hosts may still return `'delivered'`; their receipts reconcile optimistic ids.
 * `'unsupported'` — this agent cannot
 * take input mid-run (it reads one prompt per turn); `'not-running'` — the run has no live process
 * any more (it is ending); `'failed'` — the host could not tell (network error, unexpected status).
 */
export type MidRunMessageDelivery = 'delivered' | 'unsupported' | 'not-running' | 'failed' | { readonly delivery: 'delivered'; readonly id: string };

/** Delivers a complete turn to the live agent; unsupported attachments must reject the whole turn. */
export type DeliverMidRunMessage = (input: { runId: string; text: string; attachments?: readonly ChatAttachment[] }) => Promise<MidRunMessageDelivery>;

export interface ChatPaneProps extends UserTextRedactionOptions {
  report?: Pick<Logger, 'error'> | undefined;
  /** Records a failed queued message or agent-control action, so the notice carries an error id. */
  reporter?: Pick<ErrorReporter, 'record'> | undefined;
  useAgentHandleHook?: typeof useAgentHandle;
  useTHook?: typeof useT;
  useChatPaneSurfaceHook?: typeof useChatPaneSurface;
  useChatPaneComposerPlaceholderHook?: typeof useChatPaneComposerPlaceholder;
  useChatPaneRuntimeInventoryHook?: typeof useChatPaneRuntimeInventory;
  useChatPaneHook?: typeof useChatPane;
  useChatPaneTransportHook?: typeof useChatPaneTransport;
  useQueuedMessagesHook?: typeof useQueuedMessages;
  useChatPaneAgentControlHook?: typeof useChatPaneAgentControl;
  useChatPaneFileDropHook?: typeof useChatPaneFileDrop;
  useChatPaneControlsHeightHook?: typeof useChatPaneControlsHeight;
  useChatPaneSuggestionHook?: typeof useChatPaneSuggestion;
  useChatPaneNewTabLinksHook?: typeof useChatPaneNewTabLinks;
  useComposerHandlePublisherHook?: typeof useComposerHandlePublisher;
  useChatPaneTranscriptPropsHook?: typeof useChatPaneTranscriptProps;

  /** Automation base for the package-owned composer and runtime picker; false opts out. */
  agentHandle?: string | false | undefined;
  /** Explicit transport override. Omit to use AG-UI with assistantTransportPorts. */
  transport?: ChatTransport;
  assistantTransportPorts?: ChatPaneTransportInput['assistantTransportPorts'];
  assistantTransportOptions?: ChatPaneTransportInput['assistantTransportOptions'];
  /** Host-localized text shown verbatim while the active run is awaiting acceptance.
   * Omit to use the translated `Sending…` label; ignored once sending ends. */
  sendingLabel?: string;
  /** Current effective host limits, used for a warning before the first message is sent. */
  nativeToolPolicy?: NativeToolPolicyInput;
  agents?: readonly ChatPaneAgent[];
  /** Optional host effects for package-owned inventory, rescan, and health polling. */
  runtimeAccess?: ChatPaneRuntimeAccess;
  runtimeStatusPollMs?: number;
  title?: string;
  variant?: ChatPaneVariant;
  initialMessages?: ChatMessage[];
  /** Hydrate an initially unkeyed pane when the host reopens its remembered chat. */
  hydrateInitialMessages?: boolean;
  /** Unsaved composer retained by the host while the remembered transcript loads. */
  openingDraft?: import('../../hooks/opening-composer-draft.js').OpeningComposerDraft | undefined;
  /** Keep editing available while sending waits for a successfully loaded transcript. */
  conversationLoading?: boolean;
  refreshSignal?: import('../../hooks/useConversation.js').UseConversationOptions['refreshSignal'];
  conversationId?: string | null;
  initialSelection?: ChatPaneAgentSelection;
  selection?: ChatPaneAgentSelection;
  onSelectionChange?: (selection: ChatPaneAgentSelection) => void;
  runContext?: ChatPaneRunContext;
  /** Opt-in agent-control surface: WebMCP tool registration plus, when `bridgeAccess` is supplied, the daemon-relayed transports. */
  agentControl?: ChatPaneAgentControlOptions;
  onActivityChange?: (activity: ChatPaneActivity) => void;
  onReadinessChange?: (readiness: ChatPaneReadiness) => void;
  resolveRetryContext?: import('../../hooks/useConversation.js').UseConversationOptions['resolveRetryContext'];
  /** Fires with the full message list whenever it changes — the read side of an otherwise write-only pane, for a host that needs to inspect or test what the conversation actually contains. */
  onMessagesChange?: (messages: ChatMessage[]) => void;
  /** Host-only request surfaces enter the current transcript through its existing sandbox renderer. */
  subscribeToSurfaces?: (listener: (emission: SurfaceEmission) => void) => () => void;
  onRescanAgents?: () => void;
  scanningAgents?: boolean;
  daemonOnline?: boolean;
  executionMode?: 'local' | 'api';
  apiModeAvailable?: boolean;
  onExecutionModeChange?: (mode: 'local' | 'api') => void;
  /** Passed straight through to the runtime picker; see {@link ByokRuntimeSummary}. */
  byokRuntime?: ByokRuntimeSummary;
  /** Passed straight through to the runtime picker. */
  onByokModelChange?: (model: string) => void;
  /** Changes the API reasoning option through the host’s runtime binding. */
  onByokReasoningChange?: (id: string) => void;
  initialDraft?: string;
  /** Principal-scoped recent prompt recall; defaults to the origin-local default scope. */
  composerHistoryScope?: string;
  /** Optional storage effects; omitted uses bounded browser storage with memory fallback. */
  composerHistoryStorage?: ComposerHistoryStoragePort;
  /** Omit for a memory-only queue. Restored messages always require an explicit send. */
  queueStorage?: import('./hooks/queue-storage.js').ChatQueueStoragePort;
  /**
   * Keeps a queued message with its chat across switches when there is no `queueStorage`. A host that
   * remounts the pane per chat creates one with `createChatQueueMemory` and holds it above the pane;
   * omitted, the pane keeps its own, which covers only switches it stays mounted through.
   */
  queueMemory?: import('./hooks/queue-memory.js').ChatQueueMemory | undefined;
  /** Recall retention; defaults to 100. */
  composerHistoryCap?: number;
  /**
   * Confirms which previously staged attachments still exist, so a draft restored after a reload
   * never shows a chip for a file the backend has since garbage-collected — that looks intact and
   * then fails at send. Receives the cached references, returns the subset still valid; a rejection
   * is treated as "none survived".
   *
   * **Optional, and omitting it keeps the previous behavior exactly**: attachment persistence stays
   * off, nothing is written and nothing is restored, and only the draft TEXT survives a reload. No
   * existing host needs to change anything. Wire it only if the host can actually answer the
   * liveness question — restoring references it cannot vouch for is the failure this prevents.
   */
  validateAttachments?: (attachments: readonly ChatAttachment[]) => Promise<readonly ChatAttachment[]>;
  /**
   * A ref `ChatPane` populates with a `ChatPaneComposerHandle` once mounted, for a host that needs
   * to insert text into the draft from OUTSIDE this component's own props — e.g. an absolute path
   * a desktop host recovered from a native drag-drop event and could not have known at
   * `initialDraft`-seeding time. `null` before mount and after unmount; a host calling `.insertText`
   * before the pane exists has nothing to call.
   */
  composerHandle?: RefObject<ChatPaneComposerHandle | null>;
  /**
   * Called instead of queueing when the human types while the running agent is holding a question
   * open in the transcript (an interactive surface whose call to `deliverTypedAnswer.toolName` has
   * not returned — `findAwaitedTypedAnswerId`) and the turn carries no attachments. `'delivered'` clears the draft
   * (only if unchanged since it went out). A definitive `'not-pending'` refusal falls back once to
   * the ordinary message queue without a notice; a failure or throw retains the draft with a notice.
   * Terminal runs and answered or superseded cards do not accept typed answers.
   *
   * Omit it and typing while a run streams queues exactly as before.
   */
  deliverTypedAnswer?: DeliverTypedAnswer;
  /**
   * Called instead of queueing when the human sends a message while a run streams, so
   * the message reaches the running agent now rather than after it finishes. The draft clears at
   * once. `'delivered'` leaves the run going; `'unsupported'` queues attachment turns until the
   * reply finishes, or stops the run for a text-only turn (a resuming agent keeps its session).
   * `'not-running'`, `'failed'` or a throw
   * queue it behind the ending run. Never silently dropped. A held-open question still goes to
   * {@link deliverTypedAnswer} first.
   *
   * Omit it and typing while a run streams queues exactly as before.
   */
  deliverMidRunMessage?: DeliverMidRunMessage;
  placeholder?: string;
  /**
   * Rotating composer suggestions, cycled every few seconds in place of one fixed `placeholder` —
   * see `useChatPaneComposerPlaceholder`. Takes over from `placeholder` once it has two or more
   * entries; a single-entry list (or `prefers-reduced-motion: reduce`) shows that one entry with no
   * rotation. `placeholder` keeps resolving exactly as before when this is omitted or empty, so
   * this is additive — no existing host needs to change anything.
   */
  placeholders?: readonly string[];
  suggestions?: readonly string[];
  /** Host greeting shown only while the transcript is empty; never persisted as a message. */
  emptyState?: ReactNode;
  /** Controlled working-directory value. */
  workingDirectory?: string | null;
  /** Initial value used when `workingDirectory` is uncontrolled. */
  initialWorkingDirectory?: string | null;
  /** Reports a package-owned picker, recent-folder, or clear selection. */
  onChangeWorkingDirectory?: (workingDirectory: string | null) => void;
  /** Optional native filesystem effects used by the package-owned picker. */
  workingDirectoryAccess?: ChatPaneWorkingDirectoryAccess;
  /**
   * Where the working-directory control renders when `workingDirectoryAccess` is supplied.
   * Ignored when `workingDirectoryAccess` is absent — that case always uses the composer's own
   * lightweight text-input popover, regardless of this prop.
   *
   * - `'below'` (default): the package's own `WorkingDirPicker` renders beneath the composer, as
   *   it always has. Existing hosts (e.g. the reference-web example's desktop bridge) that never
   *   set this prop keep this exact behavior unchanged.
   * - `'composer'`: the control moves into the composer's action row instead, next to the
   *   attach/discovery button — clicking it calls `workingDirectoryAccess.pickWorkingDirectory`
   *   directly (the native OS dialog IS the picker, so there is no popover to open). Nothing
   *   renders below the composer in this mode. Opt in when a host wants a single working-directory
   *   control living next to "+" rather than two competing ones.
   * - `'none'`: no working-directory control renders anywhere — not the composer's folder icon,
   *   not the below-composer `WorkingDirPicker`. Opt in when a host has no real filesystem path to
   *   offer (e.g. a browser context where a directory picker can only ever yield a folder name, not
   *   a path the agent runtime can use) and a non-functional control would be worse than none.
   *
   * @default 'below'
   */
  workingDirectoryControlPlacement?: 'below' | 'composer' | 'none';
  /** Remix Icon name for the composer's working-directory trigger. @default 'folder-line' */
  workingDirectoryIcon?: string;
  projectFileNames?: ReadonlySet<string>;
  /**
   * Transcript display choices (a host's chat settings, 2026-10-11), passed straight to
   * `MessageList`: how tool calls show (`'show'` default, `'collapsed'` one line per turn, `'hidden'`
   * hides recovered calls and folds unrecovered failures — see `tool-call-display.ts`), whether the
   * "Done · time · cost" lines show
   * (default `true`), and whether the model's reasoning shows (default `false`).
   */
  toolCallDisplay?: ToolCallDisplay;
  showUsageLine?: boolean;
  showThinking?: boolean;
  /** Render host controls beside Copy in each visible message action row. */
  renderMessageActions?: ((message: ChatMessage) => ReactNode) | undefined;
  /** Host text under the named messages (for example a failed save), keyed by message id. */
  messageNotices?: Readonly<Record<string, string>> | undefined;
  /** Shows a split-arrow "fork" button beside Copy on each message. The host opens a new chat seeded
   * with a short summary and a link back to this one. Omit it and no button renders. */
  onForkFromMessage?: ((input: { messageId: string; sessionId: string }) => void) | undefined;
  /** Adds a Retry button to failed tool cards; the host decides what retrying does. */
  onRetryToolCall?: MessageListProps['onRetryToolCall'];
  /** Host-owned live approval cards and receipts, keyed by assistant message ID. */
  approvalCardsByMessageId?: MessageListProps['approvalCardsByMessageId'];
  /** Hide prior automatic-usage chips immediately when the host selects Off. Loading policy stays server-owned. */
  agentPluginsMode?: 'auto' | 'ask' | 'off';
  uploadAttachments?: (
    files: File[],
    options?: ChatPaneAttachmentUploadOptions,
  ) => Promise<ChatAttachment[]>;
  attachmentAccept?: string;
  /** Says what can be attached: the attach button's tooltip and accessible description, and a line
   * under "Attach files" in the add menu. Shown as given, so pass it already translated. */
  attachmentDescription?: string;
  disabled?: boolean;
  runtimePickerPlacement?: RuntimePickerPlacement;
  /** Theme-scoped portal target for the runtime popover. Null uses the default overlay.
   * A picker inside a native dialog uses that dialog as its target.
   */
  runtimePopoverContainer?: HTMLElement | null;
  /** Passed to the runtime picker as `modelMenuFooter`. */
  runtimeModelMenuFooter?: ReactNode;
  /** Passed to the runtime picker as `effortMenuFooter`. */
  runtimeEffortMenuFooter?: ReactNode;
  /**
   * `footerAccessories` AND `leadingAccessories` are both excluded here for the same reason:
   * `ChatPane` itself always owns both ends of the composer's slot row. The footer is always the
   * `AgentRuntimePicker` (see `slots` assembly below); the leading, pinned-context zone is always
   * assembled from this interface's own {@link leadingAccessory} prop. A `composerSlots` value
   * carrying either key used to type-check but silently lose the value at runtime — `ChatPane`'s
   * `slots` object always overwrote both keys unconditionally — so this `Omit` turns that dead end
   * into a compile error instead of a debugging session.
   */
  composerSlots?: Omit<ComposerSlots, 'footerAccessories' | 'leadingAccessories'>;
  /**
   * Control props left out on purpose. With `isDevMode`, `ChatPane` warns once per mount about any
   * other of them that is missing.
   */
  omittedControls?: readonly ChatPaneControlProp[];
  /** Your bundler's dev-build flag, such as `import.meta.env.DEV`. It turns that warning on. */
  isDevMode?: boolean | undefined;
  useMissingControlWarningHook?: typeof useMissingControlWarning;
  header?: ReactNode;
  /**
   * Content for the composer's pinned-context zone — the space above the input that a host
   * populates with whatever it wants pinned there (selected plugins, MCP servers, anything else),
   * and which Jini renders and animates as a first-class part of the composer control (see
   * `CHAT_PANE_STYLES`'s `.jini-composer-leading` rules). `undefined`/`null` renders nothing at
   * all, so an idle composer reserves no space for this zone.
   */
  leadingAccessory?: ReactNode;
  footer?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export interface ChatPaneAttachmentUploadOptions {
  /** Aborted when the composer resets, the pane unmounts, or the upload is superseded. */
  signal: AbortSignal;
  /** Stable identifier shared by uploads staged for the same composer turn. */
  batchId: string;
  /**
   * Resolves when this upload is assigned to a waiting message, or to undefined if it ends first.
   * A host can observe this alongside the upload to retain the files independently of the pane.
   */
  queueOwner?: Promise<{ readonly conversationId: string | null; readonly inputId: string } | undefined>;
}

export type { ByokRuntimeSummary } from './byok-runtime-types.js';

export interface AgentRuntimePickerProps {
  /** Stable automation base; generated by default, false opts out at every leaf. */
  agentHandle?: string | false | undefined;
  agents: readonly ChatPaneAgent[];
  nativeToolPolicy?: NativeToolPolicyInput;
  value: ChatPaneAgentSelection;
  onChange: (selection: ChatPaneAgentSelection) => void;
  onRescan?: () => void;
  scanning?: boolean;
  daemonOnline?: boolean;
  placement?: RuntimePickerPlacement;
  /** Theme-scoped portal target for the runtime popover. Null uses the default overlay.
   * A picker inside a native dialog uses that dialog as its target.
   */
  popoverContainer?: HTMLElement | null;
  executionMode?: 'local' | 'api';
  apiModeAvailable?: boolean;
  onExecutionModeChange?: (mode: 'local' | 'api') => void;
  /** Read while `executionMode === 'api'`; ignored in `'local'`. */
  byokRuntime?: ByokRuntimeSummary;
  /** Persists a model chosen from the BYOK row. Supplying it (with `byokRuntime.models`) is what
   *  makes that row an editable picker rather than a read-only value. */
  onByokModelChange?: (model: string) => void;
  /** Changes the API reasoning option through the host’s runtime binding. */
  onByokReasoningChange?: (id: string) => void;
  agentIconBasePath?: string;
  /** A host control shown under the model choices in the composer bar's model menu. */
  modelMenuFooter?: ReactNode;
  /** A host control shown under the levels in the reasoning-effort menu. */
  effortMenuFooter?: ReactNode;
}
