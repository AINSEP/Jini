import { LoadFailure } from "../../../react/components/LoadFailure.js";
import { AdminRecoveryBoundary } from '../../../core/react/bind-react.js';
import { useMemo, type ComponentProps, type ComponentType, type ReactElement } from "react";
import type { KitChatPaneProps, KitChatSettingsDialogProps, KitJiniChatProviderProps } from "../../../react/kit.js";
import type { ConfirmDialog } from "../../../react/index.js";
import type { SkillInstallConfirmation } from "../../../screens/skills/SkillInstallConfirmation.js";
import type { DockCleanupHeaderProps, DockChatCleanup, DockChatCleanupPanel, UseDockChatCleanup } from "./DockCleanupHeader.js";
import type { AssistantDockProps } from "./AssistantDock.js";
import type { AssistantDockState } from "./AssistantDock.state.hooks.js";
import type { FailureSurfaceContext } from "./AgentFailureCard.hooks.js";
import type { DockLeadingAccessory } from "./DockLeadingAccessory.js";
import type { FolderPathButton } from "./FolderPathButton.js";
import type { DockHeaderSlots } from "./DockHeader.js";
import type { dockSettingsMenuSections } from "./dock-header-rules.js";
import type { CHAT_TOOL_CALL_OPTIONS, chatPaneDisplayProps } from "./chat-display-preferences.js";
import type { REPLY_LENGTH_OPTIONS } from "@jini-ai/core/contracts/agents/reply-length";
import { chatPaneSessionProps, chatPaneChromeProps, chatPaneComposerProps } from "./dock-pane-props.js";
import { KeptPaneHeader } from "./KeptPaneHeader.js";

type DockState = AssistantDockState;
type PaneProps = DockHeaderSlots & Pick<AssistantDockProps, "behaviorSettings"> & {
  dock: DockState;
  kit: {
    FailureSurfaceProvider: ComponentType<ComponentProps<typeof FailureSurfaceContext.Provider>>;
    DockLeadingAccessory: ComponentType<ComponentProps<typeof DockLeadingAccessory>>;
    FolderPathButton: ComponentType<ComponentProps<typeof FolderPathButton>>;
    JiniChatProvider: ComponentType<KitJiniChatProviderProps>;
    ChatSettingsDialog: ComponentType<KitChatSettingsDialogProps>;
    ConversationTitle: DockCleanupHeaderProps<DockChatCleanup>["ConversationTitle"];
    DockCleanupHeader: ComponentType<Omit<DockCleanupHeaderProps<DockChatCleanup>, "DockHeader">>;
    /** The settings-dialog half of the chat cleanup (broom toggle and age cleanup). */
    ChatCleanupPanel: DockChatCleanupPanel<DockChatCleanup>;
    /** The chat-list half ("Delete selected", "Done"), shown while rows are ticked. */
    ChatCleanupSelectionActions: DockChatCleanupPanel<DockChatCleanup>;
    SkillInstallConfirmation: ComponentType<ComponentProps<typeof SkillInstallConfirmation>>;
    ConfirmDialog: ComponentType<ComponentProps<typeof ConfirmDialog>>;
    PushToTalkMicButton: ComponentType<{ onTranscript: (text: string) => void }>;
    chat: { useT: () => (key: string) => string };
  };
  hooks: { useDockChatCleanup: UseDockChatCleanup<DockChatCleanup>; useWiredAssistantSubagentsSettings: DockCleanupHeaderProps<DockChatCleanup>["useSubagentsSettingsHook"] };
  deps: {
    dockSettingsMenuSections: typeof dockSettingsMenuSections;
    toolCallOptions: typeof CHAT_TOOL_CALL_OPTIONS;
    replyLengthOptions: typeof REPLY_LENGTH_OPTIONS;
    chatPaneDisplayProps: typeof chatPaneDisplayProps;
    typedAnswerPoster: NonNullable<KitChatPaneProps["deliverTypedAnswer"]>;
    midRunMessagePoster: NonNullable<KitChatPaneProps["deliverMidRunMessage"]>;
    onSecretRedacted: NonNullable<KitChatPaneProps["onSecretRedacted"]>;
    subscribeToAdminPageSurfaces: NonNullable<KitChatPaneProps["subscribeToSurfaces"]>;
    translateAiAssistant: DockCleanupHeaderProps<DockChatCleanup>["translateAiAssistant"];
    skillInstallConfirmationHost: Omit<ComponentProps<typeof SkillInstallConfirmation>, "install" | "locale">;
    voiceInputEnabled: boolean;
    isDesktopAdmin: (required: {}) => boolean;
    onConfigureApi?: () => void;
    hasUsableAdminKey: (required: { apiKey: string; stored: { isSet: boolean } }) => boolean;
    assistantTitleKey: string;
    folderWindowNoteKey: string;
    localCliDataAttribute: string;
  };
};

export function bindDockChatPane({ kit, hooks, deps }: {
  kit: PaneProps["kit"];
  hooks: PaneProps["hooks"];
  deps: Omit<PaneProps["deps"], "typedAnswerPoster" | "midRunMessagePoster"> & {
    createAdminTypedAnswerPoster: (required: { fetch: typeof globalThis.fetch }) => NonNullable<KitChatPaneProps["deliverTypedAnswer"]>;
    createMidRunMessagePoster: (required: { baseUrl: string; fetch: typeof globalThis.fetch }, optional: { onSecretRedacted: NonNullable<KitChatPaneProps["onSecretRedacted"]> }) => NonNullable<KitChatPaneProps["deliverMidRunMessage"]>;
    fetch: typeof globalThis.fetch;
    baseUrl: string;
  };
}, _optional = {}) {
  const { createAdminTypedAnswerPoster, createMidRunMessagePoster, fetch, baseUrl, onSecretRedacted } = deps;
  /**
   * Typed answers to a pending `assistant_ask_choice` (jl A1a/A1b): `ChatPane` calls this instead of
   * queueing when the operator types while the agent holds a question card open. Module scope for the
   * same reason as the renderer hook's `mcpUiToolCaller` — one stable instance, same route.
   * See `typed-answer-poster.ts`.
   */
  const typedAnswerPoster = createAdminTypedAnswerPoster({ fetch });
  /**
   * A message sent while a run streams goes to the running agent (`POST /api/runs/:runId/messages`,
   * proxied to the daemon) instead of waiting behind the run; an agent that cannot take it mid-run
   * keeps working and the text waits for its next turn. Module scope, like the typed-answer poster.
   */
  const midRunMessagePoster = createMidRunMessagePoster({ baseUrl, fetch }, { onSecretRedacted });
  const paneDeps = { ...deps, typedAnswerPoster, midRunMessagePoster };
  return function BoundDockChatPane(props: Pick<PaneProps, "dock" | "behaviorSettings"> & DockHeaderSlots, _optional = {}) {
    return <DockChatPane {...props} kit={kit} hooks={hooks} deps={paneDeps} />;
  };
}

/** The dock owns recovery even if one of its providers fails before the conversation renders. */
export function DockChatPane(props: PaneProps, _optional = {}): ReactElement {
  return <AdminRecoveryBoundary title={props.dock.t({ key: "The assistant dock could not open." })}
    incident={{ step: "Open assistant dock", operation: "admin.assistant.dock" }}>
    <DockChatPaneContents {...props} />
  </AdminRecoveryBoundary>;
}

function dockPaneKey({ paneKey, openingDraft }: Pick<DockState["chats"], "paneKey" | "openingDraft">): string {
  return paneKey === "new" ? openingDraft?.id ?? paneKey : paneKey;
}

function useMessageSaveNotices(failures: ReadonlyMap<string, string> | undefined, i18n: DockState["chatI18n"]) {
  return useMemo(() => {
    if (!failures) return undefined;
    return Object.fromEntries(Array.from(failures, ([id, reason]) => [id, reason
      ? i18n.t("Couldn't save this message: {reason}", { reason })
      : i18n.t("Couldn't save this message")]));
  }, [failures, i18n]);
}

/** The dock's view: providers, the failure/skill surfaces, the drop zone around the chat pane, and its dialogs. */
function DockChatPaneContents({ dock, kit, hooks, deps, behaviorSettings, useMessageSaveNoticesHook = useMessageSaveNotices, ...slots }: PaneProps & { useMessageSaveNoticesHook?: typeof useMessageSaveNotices }): ReactElement {
  const { JiniChatProvider, FailureSurfaceProvider, SkillInstallConfirmation, ConfirmDialog, ChatSettingsDialog, ChatCleanupPanel } = kit;
  const { skillInstallConfirmationHost: SKILL_INSTALL_CONFIRMATION_HOST, dockSettingsMenuSections, toolCallOptions, replyLengthOptions } = deps;
  const { ChatPaneView, renderers, locale, t, chatI18n, conversationDelete, chatDisplay, agentPlugins, chatSettings, agentPermissions, executionPolicy, pageActivationError, chats, skillInstall, discoveryDraft, captureComposerClick, folderDrop, failureSurface } = dock;
  // One cleanup per dock, here rather than in the header: its toggle lives in the More settings
  // dialog while its ticking and pins drive the header's switcher, so both must read one state.
  const chatCleanup = hooks.useDockChatCleanup({ t, locale, untitled: chatI18n.t("Untitled") });
  const { header, ...chrome } = chatPaneChromeProps({ dock, kit, hooks, deps, chatCleanup, ...slots, ...(behaviorSettings ? { behaviorSettings } : {}) });
  const paneKey = dockPaneKey(chats);
  const messageNotices = useMessageSaveNoticesHook(chats.messageSaveFailures, chatI18n);
  const conversationFailure = { title: t({ key: "The assistant conversation could not open." }),
    incident: { step: "Open assistant conversation", operation: "admin.assistant.render" } };
  return (
    <JiniChatProvider transport={failureSurface.transport} i18n={chatI18n} extEventRendererRegistry={renderers.registry}>
      <FailureSurfaceProvider value={failureSurface.actions}>
      <SkillInstallConfirmation install={skillInstall} locale={locale} {...SKILL_INSTALL_CONFIRMATION_HOST} />
      {pageActivationError && <div className="jini-chat-pane__notice" role="alert">{t({ key: pageActivationError })}</div>}
      {dock.forkError && <div className="jini-chat-pane__notice" role="alert">{dock.forkError.message} ({dock.forkError.code})</div>}
      {chats.loadFailure && (
        <LoadFailure message={conversationFailure.title} detail={chats.loadFailure.detail}
          onRetry={chats.loadFailure.retry} t={(key) => t({ key })} className="jini-chat-pane__notice" />
      )}
      {dock.composerCatalogFailure && (
        <LoadFailure message={t({ key: "Could not load composer capabilities." })}
          error={dock.composerCatalogFailure.error} onRetry={dock.composerCatalogFailure.retry}
          t={(key) => t({ key })} className="jini-chat-pane__notice" />
      )}
      {/* ChatPane takes `transport` directly as well as via the provider — the package's
          components read their dependencies from props, not implicitly from context. */}
      <div className="admin-chat-dock-drop" data-testid="admin-chat-driver-root" {...{ [deps.localCliDataAttribute]: executionPolicy.visibility }} data-conversation-id={chats.activeId ?? ""} ref={discoveryDraft.rootRef} style={{ display: "contents" }} onClickCapture={captureComposerClick} onChangeCapture={discoveryDraft.captureDraft} onDropCapture={folderDrop.handleDropCapture}>
      <KeptPaneHeader header={<AdminRecoveryBoundary {...conversationFailure}>{header}</AdminRecoveryBoundary>}>
      {(headerSlot) => <AdminRecoveryBoundary key={paneKey} {...conversationFailure}>
      <ChatPaneView
        // Remounts the pane on a conversation switch. `ChatPane` owns its transcript and takes
        // `initialMessages` only at mount, so re-keying is how a different conversation's history
        // gets in — pushing new messages into a live pane would fight its own state.
        // The initial reopen hydrates the unbound pane so its composer stays live.
        key={paneKey}
        {...chatPaneSessionProps({ dock, kit, hooks, deps })}
        {...chrome}
        {...chatPaneComposerProps({ dock, kit, hooks, deps })}
        {...(messageNotices ? { messageNotices } : {})}
        header={headerSlot}
      />
      </AdminRecoveryBoundary>}
      </KeptPaneHeader>
      <ConfirmDialog {...conversationDelete.dialog} />
      <ChatSettingsDialog {...behaviorSettings} open={chatSettings.open} onClose={chatSettings.close} t={(key) => t({ key })}
        displaySections={dockSettingsMenuSections({ t: (key) => t({ key }), toolCallOptions, replyLengthOptions }, { display: chatDisplay, agentPlugins })} permissions={agentPermissions}
        displayExtra={<ChatCleanupPanel cleanup={chatCleanup} confirm={conversationDelete.confirm} />} />
      </div>
      </FailureSurfaceProvider>
    </JiniChatProvider>
  );
}

