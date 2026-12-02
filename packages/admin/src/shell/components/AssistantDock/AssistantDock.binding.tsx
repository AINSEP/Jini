import { bindAssistantDock } from "./AssistantDock.js";
import { bindAssistantDockState } from "./AssistantDock.state.hooks.js";
import { bindDockChatPane } from "./DockChatPane.js";
import { ConfirmDialog } from "../../../react/components/ConfirmDialog/ConfirmDialog.js";
import { useConfirmRequest } from "../../../react/components/ConfirmDialog/use-confirm-request.js";
import { publishContentRefresh } from "../../lib/content-refresh-bus.js";
import { publishSettingsRefresh } from "../../lib/settings-refresh-bus.js";
import { subscribeToAdminPageSurfaces } from "../../lib/admin-frontend-session.js";
import { useNativeFolderPicker } from "../../../screens/fs-files/use-native-folder-picker.hooks.js";
import { useConversationRefreshSignal } from "./hooks/conversation-refresh.hooks.js";
import { replaceBrowserQuery } from "../../hooks/use-conversation-deep-link.js";
import { useSelectedSkills, useComposerDiscoveryDraft, useSkillOnlySend } from "../../../screens/plugins/composer-skills.hooks.js";
import { useAssistantEmptyState } from "./hooks/use-assistant-empty-state.hooks.js";
import { useSelectedAgentAuthWarning } from "./hooks/use-selected-agent-auth-warning.hooks.js";
import { useComposerSendStopGuard } from "./hooks/use-composer-send-stop-guard.hooks.js";
import { FailureSurfaceContext, useAgentFailureSurface } from "./AgentFailureCard.hooks.js";
import { selectedLocalCliReasoning, hasUsableAdminKey } from "../../lib/execution-settings-ledger.js";
import { useMessagesChangeHandler } from "./hooks/messages-change.hooks.js";
import { useRunContext } from "./hooks/run-context.hooks.js";
import { resolveSkillsAvailable, useSkillAwareAttachmentUploader } from "./hooks/composer-files.hooks.js";
import { useSelectedAgentPlugins, useSelectedPluginChips } from "./hooks/selected-agent-plugins.hooks.js";
import { useAssistantTransportSeam, useLocalCliDaemonPrewarm } from "./hooks/assistant-transport.hooks.js";
import { DockCleanupHeader } from "./DockCleanupHeader.js";
import { DockHeader } from "./DockHeader.js";
import { DockLeadingAccessory } from "./DockLeadingAccessory.js";
import { FolderPathButton } from "./FolderPathButton.js";
import { dockSettingsMenuSections } from "./dock-header-rules.js";
import { CHAT_TOOL_CALL_OPTIONS, chatPaneDisplayProps } from "./chat-display-preferences.js";
import { REPLY_LENGTH_OPTIONS, visibleAssistantRuntimePreferences } from "./assistant-runtime-preferences.js";
import { SkillInstallConfirmation } from "../../../screens/skills/SkillInstallConfirmation.js";
import { VOICE_INPUT_ENABLED } from "../../../screens/voice-input/voice-input-config.js";
import { useAssistantPromptRequests } from "../../lib/assistant-prompt-bus.js";

type StateBinding = Parameters<typeof bindAssistantDockState>[0];
type PaneBinding = Parameters<typeof bindDockChatPane>[0];

const stateHooks = {
  useConfirmRequest, usePrewarm: useLocalCliDaemonPrewarm, useAssistantTransportSeam,
  useSkillUploader: useSkillAwareAttachmentUploader, useSelectedAgentAuthWarning,
  usePins: useSelectedAgentPlugins, useSelectedSkills, useComposerDiscoveryDraft,
  useComposerSendStopGuard, useChips: useSelectedPluginChips, useAssistantPromptRequests,
  useSkillOnlySend, useNativeFolderPicker, useMessages: useMessagesChangeHandler,
  useContext: useRunContext, useAgentFailureSurface, useAssistantEmptyState, useConversationRefreshSignal,
} satisfies Partial<StateBinding["hooks"]>;
const stateDeps = {
  visibleAssistantRuntimePreferences, resolveSkillsAvailable, selectedLocalCliReasoning,
  publishSettingsRefresh, publishContentRefresh, replaceBrowserQuery,
} satisfies Partial<StateBinding["deps"]>;
const paneKit = {
  FailureSurfaceProvider: FailureSurfaceContext.Provider, DockLeadingAccessory, FolderPathButton,
  DockCleanupHeader: (props, _optional = {}) => <DockCleanupHeader {...props} DockHeader={DockHeader} />,
  SkillInstallConfirmation, ConfirmDialog,
} satisfies Partial<PaneBinding["kit"]>;
const paneDeps = {
  dockSettingsMenuSections, toolCallOptions: CHAT_TOOL_CALL_OPTIONS, replyLengthOptions: REPLY_LENGTH_OPTIONS,
  chatPaneDisplayProps, subscribeToAdminPageSurfaces, voiceInputEnabled: VOICE_INPUT_ENABLED, hasUsableAdminKey,
} satisfies Partial<PaneBinding["deps"]>;

type Defaulted<Binding, Defaults> = Omit<Binding, keyof Defaults> & Partial<Pick<Binding, Extract<keyof Binding, keyof Defaults>>>;

/** Host IO, translations, product identity and external components stay explicit ports. */
export interface AssistantDockBinding {
  state: {
    kit: StateBinding["kit"];
    hooks: Defaulted<StateBinding["hooks"], typeof stateHooks>;
    deps: Defaulted<StateBinding["deps"], typeof stateDeps>;
  };
  pane: {
    // The settings-dialog half (broom toggle, age cleanup) and the chat-list half (delete selected,
    // done) share one cleanup DockChatPane wires; the host adapts its external cleanup components.
    kit: Defaulted<PaneBinding["kit"], typeof paneKit>;
    hooks: PaneBinding["hooks"];
    deps: Defaulted<PaneBinding["deps"], typeof paneDeps>;
  };
}

type BindingOverrides<Binding> = { [Key in keyof Binding]?: Partial<Binding[Key]> };
export interface AssistantDockBindingOptions {
  state?: BindingOverrides<StateBinding>;
  pane?: BindingOverrides<PaneBinding>;
}

/** Compose the existing admin state and pane once; never import another package's implementation.
 * All hooks remain replaceable through binding options and the dock's existing injectable props. */
export function bindAssistantDockShell({ state, pane }: AssistantDockBinding, optionalArgs: AssistantDockBindingOptions = {}) {
  const useAssistantDockStateHook = bindAssistantDockState({
    kit: { ...state.kit, ...optionalArgs.state?.kit },
    hooks: { ...stateHooks, ...state.hooks, ...optionalArgs.state?.hooks },
    deps: { ...stateDeps, ...state.deps, ...optionalArgs.state?.deps },
  });
  const DockChatPane = bindDockChatPane({
    kit: { ...paneKit, ...pane.kit, ...optionalArgs.pane?.kit },
    hooks: { ...pane.hooks, ...optionalArgs.pane?.hooks },
    deps: { ...paneDeps, ...pane.deps, ...optionalArgs.pane?.deps },
  });
  return bindAssistantDock({ hooks: { useAssistantDockStateHook }, kit: { DockChatPane } });
}
