import { createElement } from 'react';
import { withoutUndefined } from '@jini-ai/core/records';
import * as ui from '@jini-ai/ui';
import * as uiCore from '@jini-ai/ui/core';
import * as query from '@jini-ai/ui/fetch-query';
import * as theme from '@jini-ai/ui/theme';
import * as controls from '@jini-ai/ui-kit/react';
import { TabBar, resolveTabBarTabIndex, useTabBarKeyboard } from '@jini-ai/ui/tab-strip';
import { PreviewModalShell, renderMarkdownToSafeHtml } from '@jini-ai/ui/renderers';
import { buildSandboxProxyDataUrl } from '@jini-ai/ui/mcp-ui/surfaces';
import { startVisibleInterval } from '@jini-ai/ui/visible-interval';
import { findEditorBlockOpening, isEditorSourceError } from '@jini-ai/canvas/html-editor';
import { parse5SourceRanges } from '@jini-ai/canvas/adapters/parse5';
import * as chat from '@jini-ai/chat/react';
import * as chatCore from '@jini-ai/chat/core';
import { createAgentInventorySnapshot } from '@jini-ai/chat/browser/agent-inventory';
import { createA2uiActionPoster, createChatAttachmentValidator, createConditionalHistoryRead } from '@jini-ai/chat/transports/http';
import * as surfaces from '@jini-ai/agent-plugins/admin-surfaces';
import { isProviderSettingRequired } from '@jini-ai/plugins/host';
import { useAgentPluginFileTree } from '../agent-plugins/react/hooks/AgentPluginInspector.hooks.js';
import type { AdminKit, AdminKitInput, AdminKitValues } from './kit.js';
import type { AdminSurfaceMountRecord } from './kit-admin-surfaces.js';

const components = {
  Button: controls.Button,
  IconButton: controls.IconButton,
  TextField: controls.TextField,
  TextArea: controls.TextArea,
  Select: controls.Select,
  Switch: controls.Switch,
  Dialog: controls.Dialog,
  ConfirmDialog: controls.ConfirmDialog,
  Tabs: controls.Tabs,
  Menu: controls.Menu,
  Notice: controls.Notice,
  Spinner: ui.Spinner,
  Badge: controls.Badge,
  InfoTip: ui.InfoTip,
  Lightbox: ui.Lightbox,
  WidgetSelect: ui.Select,
  TabBar,
  ErrorNotice: ui.ErrorNotice,
  Icon: ui.Icon,
  RemixIcon: ui.RemixIcon,
  Toast: ui.Toast,
  I18nProvider: ui.I18nProvider,
  // These widgets express an unset optional prop by its absence.
  SettingsDialogShell: ({ tabs, ...props }) => createElement(ui.SettingsDialogShell, { tabs, ...withoutUndefined({ source: props }) }),
  CodeWithLines: ui.CodeWithLines,
  CodeWrapToggle: ui.CodeWrapToggle,
  PreviewModalShell,
  SecretInput: ui.SecretInput,
  SeeMore: ui.SeeMore,
  SearchableModelSelect: ui.SearchableModelSelect,
  FileDropzone: ({ onFiles, ...props }) => createElement(ui.FileDropzone, { onFiles, ...withoutUndefined({ source: props }) }),
} satisfies AdminKitInput['components'];

const hooks = {
  useAdminLocale: () => ui.useI18n().locale,
  useAgentHandle: ui.useAgentHandle,
  useDirtyGuard: ui.useDirtyGuard,
  useSettlementGeneration: ui.useSettlementGeneration,
  useT: ui.useT,
  useTabBarKeyboard,
  useSerialWrites: ui.useSerialWrites,
  useCodeWrap: ui.useCodeWrap,
  // The file-tree hook uses its own locale fallback when the host supplies no locale.
  useAgentPluginFileTree: (required, { locale } = {}) =>
    useAgentPluginFileTree(required, locale === undefined ? {} : { locale }),
  useInfoTip: ui.useInfoTip,
  usePanelPosition: ui.usePanelPosition,
  useSelectDropdown: ui.useSelectDropdown,
  useTabbedDialog: ui.useTabbedDialog,
  useCopyToClipboard: ui.useCopyToClipboard,
  useExecutionCredential: ui.useExecutionCredential,
  useSettingsSlice: ui.useSettingsSlice,
  useStandingDraftAutosave: ui.useStandingDraftAutosave,
  useWiredCopyToClipboard: ui.useWiredCopyToClipboard,
  useCursorPages: query.useCursorPages,
  useI18n: ui.useI18n,
  useDebouncedHtmlPreview: ui.useDebouncedHtmlPreview,
} satisfies AdminKitInput['hooks'];

const findOpening: AdminKitValues['findEditorBlockOpening'] = (required) => {
  const range = findEditorBlockOpening({ ...required, sourceRanges: parse5SourceRanges });
  // The source editor needs the authored tag text along with its offsets.
  return range && { ...range, openingTag: required.html.slice(range.start, range.end) };
};

function surfaceMount({ descriptor, ...mount }: AdminSurfaceMountRecord): Parameters<typeof surfaces.validateAdminSurfaceMessage>[0]['mount'] {
  return { ...mount, descriptor: { actions: descriptor.actions, ...withoutUndefined({ source: { linkOrigins: descriptor.linkOrigins } }) } };
}

const values = {
  isProviderSettingRequired,
  SETTINGS_DIALOG_DICTIONARIES: ui.SETTINGS_DIALOG_DICTIONARIES,
  DEFAULT_NOTIFICATIONS_PREFERENCES: uiCore.DEFAULT_NOTIFICATIONS_PREFERENCES,
  UNREACHABLE_RETRY_DELAYS_MS: ui.UNREACHABLE_RETRY_DELAYS_MS,
  LOCAL_BACKUP_PRINCIPAL_ID: ui.LOCAL_BACKUP_PRINCIPAL_ID,
  buildSandboxProxyDataUrl,
  openLightboxDialog: ui.openLightboxDialog,
  closeLightboxDialog: ui.closeLightboxDialog,
  resolveTabBarTabIndex,
  hasPermission: ui.hasPermission,
  standingDraftRecoveryMessage: ui.standingDraftRecoveryMessage,
  createStandingDraftLocalBackup: ui.createStandingDraftLocalBackup,
  createFailureChannel: ui.createFailureChannel,
  resolveInitialActiveTabId: ui.resolveInitialActiveTabId,
  findActiveTab: ui.findActiveTab,
  readableTextColor: ui.readableTextColor,
  canAcceptRefresh: ui.canAcceptRefresh,
  mergeSaveStates: ui.mergeSaveStates,
  SAVE_DEBOUNCE_MS: ui.SAVE_DEBOUNCE_MS,
  startVisibleInterval,
  nextConfigForAgentSelect: ui.nextConfigForAgentSelect,
  nextConfigForAgentModel: ui.nextConfigForAgentModel,
  nextConfigForAgentReasoning: ui.nextConfigForAgentReasoning,
  resolveSelectedPreset: ui.resolveSelectedPreset,
  createExecutionHttpAdapter: ui.createExecutionHttpAdapter,
  requireExecutionResponseData: ui.requireExecutionResponseData,
  retryWhileUnreachable: ui.retryWhileUnreachable,
  createBrowserViewerClipboard: ui.createBrowserViewerClipboard,
  folderPathsFromDataTransfer: ui.folderPathsFromDataTransfer,
  findEditorBlockOpening: findOpening,
  isEditorSourceError,
  resolveAccentColor: ui.resolveAccentColor,
  normalizeAccentColor: ui.normalizeAccentColor,
  resolveSelectTriggerLabel: ui.resolveSelectTriggerLabel,
  infoTipBubbleStyle: ui.infoTipBubbleStyle,
  renderMarkdownToSafeHtml: markdown => renderMarkdownToSafeHtml({ markdown }),
  sourceDisplayLabel: ui.sourceDisplayLabel,
  adminSurfaceFrameAttributes: surfaces.adminSurfaceFrameAttributes,
  readAdminSurfaceTheme: surfaces.readAdminSurfaceTheme,
  adminSurfaceThemeMessage: surfaces.adminSurfaceThemeMessage,
  adminSurfaceInitMessage: surfaces.adminSurfaceInitMessage,
  adminSurfaceActionResponse: surfaces.adminSurfaceActionResponse,
  createAdminSurfaceMount: surfaces.createAdminSurfaceMount,
  openAdminSurfaceLink: ({ mount, ...input }) => surfaces.openAdminSurfaceLink({ ...input, mount: surfaceMount(mount) }),
  readAdminSurfaceResize: surfaces.readAdminSurfaceResize,
  validateAdminSurfaceMessage: ({ mount, event }) => surfaces.validateAdminSurfaceMessage({ event, mount: surfaceMount(mount) }),
} satisfies AdminKitValues;

const chatBindings = {
  useT: chat.useT,
  createMidRunMessagePoster: chat.createMidRunMessagePoster,
  createTypedAnswerPoster: chat.createTypedAnswerPoster,
  createA2uiActionPoster,
  useFabPosition: chat.useFabPosition,
  resolveChatPaneSelection: chat.resolveChatPaneSelection,
  conversationTitleForDisplay: chatCore.conversationTitleForDisplay,
  deriveConversationTitle: chatCore.deriveConversationTitle,
  mcpUiSurfaceSlotKey: chat.mcpUiSurfaceSlotKey,
  midRunUserMessageSlotKey: chat.midRunUserMessageSlotKey,
  MCP_UI_EXT_EVENT_NAME: chat.MCP_UI_EXT_EVENT_NAME,
  MID_RUN_USER_MESSAGE_EXT_EVENT_NAME: chat.MID_RUN_USER_MESSAGE_EXT_EVENT_NAME,
  SECRET_REDACTED_NOTICE: chatCore.SECRET_REDACTED_NOTICE,
  CREDENTIAL_CARD_GUIDANCE: chatCore.CREDENTIAL_CARD_GUIDANCE,
  isTerminalRunStatus: chatCore.isTerminalRunStatus,
  createExtEventRendererRegistry: chat.createExtEventRendererRegistry,
  createLastConversationStore: chat.createLastConversationStore,
  createAssistantChatsClient: chat.createAssistantChatsClient,
  createAgentInventorySnapshot,
  createConditionalHistoryRead,
  createChatAttachmentValidator,
  ChatPane: chat.ChatPane,
  ChatSettingsDialog: chat.ChatSettingsDialog,
  JiniChatProvider: chat.JiniChatProvider,
  ChatDockHeader: chat.ChatDockHeader,
  ConversationList: chat.ConversationList,
  ChatSettingsSegmented: chat.ChatSettingsSegmented,
  McpUiSurfaceCard: chat.McpUiSurfaceCard,
  A2uiSurfaceCard: chat.A2uiSurfaceCard,
  createDaemonAttachmentUploader: chat.createDaemonAttachmentUploader,
} satisfies AdminKit['chat'];

const mediaProviderRules = {
  sortProvidersByConfigured: ui.sortProvidersByConfigured,
  isEntryPresent: ui.isEntryPresent,
  isMarkerOnlyEntry: ui.isMarkerOnlyEntry,
  maskedKeyLabel: ui.maskedKeyLabel,
  isProviderBaseUrlInvalid: ui.isProviderBaseUrlInvalid,
  invalidBaseUrlProviderIds: ui.invalidBaseUrlProviderIds,
} satisfies AdminKit['mediaProviders']['rules'];

type KitSection = 'components' | 'hooks' | 'query' | 'theme' | 'values' | 'chat' | 'mediaProviders';

export type DefaultAdminKitOverrides = Omit<AdminKitInput, KitSection>
  & { [Section in Exclude<KitSection, 'chat' | 'mediaProviders'>]?: Partial<AdminKitInput[Section]> }
  & {
    chat?: Partial<AdminKit['chat']> | false;
    mediaProviders?: Partial<Omit<AdminKit['mediaProviders'], 'rules'>> & {
      rules?: Partial<AdminKit['mediaProviders']['rules']>;
    } | false;
  };

/** Builds a kit once at the host root using the stock browser implementations. */
export function createDefaultAdminKit(overrides: DefaultAdminKitOverrides = {}): AdminKitInput {
  const { components: customComponents, hooks: customHooks, query: customQuery, theme: customTheme,
    values: customValues, chat: customChat, mediaProviders, ...optionalSlots } = overrides;
  return {
    ...optionalSlots,
    components: { ...components, ...customComponents },
    hooks: { ...hooks, ...customHooks },
    query: { useFetchQuery: query.useFetchQuery, useFetchMutation: query.useFetchMutation, useInvalidate: query.useInvalidate,
      useCachedLoader: query.useCachedLoader, useFetchQueryScope: query.useFetchQueryScope, ...customQuery },
    theme: { applyAdminTheme: theme.applyAdminTheme, resolveColorScheme: theme.resolveColorScheme,
      defaultAdminTheme: theme.defaultAdminTheme, ...customTheme },
    values: { ...values, ...customValues },
    // Hosts can opt out of these surfaces through the existing provider contract.
    chat: customChat === false ? false : { ...chatBindings, ...customChat },
    mediaProviders: mediaProviders === false ? false : {
      useMediaProvidersTab: ui.useMediaProvidersTab,
      ...mediaProviders,
      rules: { ...mediaProviderRules, ...mediaProviders?.rules },
    },
  };
}
