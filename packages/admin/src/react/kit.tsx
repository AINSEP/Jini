import type { ReadDraftRecoveryBasis, StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot, StandingDraftStaleBasis } from "@jini-ai/core/contracts/standing-draft";
export type { StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot, StandingDraftStaleBasis } from "@jini-ai/core/contracts/standing-draft";
/**
 * @file The UI contract every @jini-ai/admin React screen renders through. Admin imports no UI
 * package (owner 2026-11-15: everything injected): it states the primitives, hooks, fetch-query
 * and theme functions it needs, with only the props it passes, and the host supplies them once via
 * <AdminKitProvider kit={...}>. Shapes are local copies so this package's published types pin no
 * UI library. Hosts use `satisfies AdminKitInput` to check their bindings, including any sections
 * they omit. The provider validates eager bindings in the first kit before rendering its children.
 *
 * Hook slots are only legal because the provider keeps the FIRST kit it receives: a kit whose hooks
 * changed identity between renders would break React's hook order (same rule as fetch-query's
 * FetchQueryBinding, "keep the adapter fixed for this provider's lifetime").
 */
import { createContext, forwardRef, useContext, useEffect, useState } from 'react';
import type { ComponentProps, ComponentType, CSSProperties, Dispatch, KeyboardEvent as ReactKeyboardEvent, MouseEvent,
  ReactNode, RefObject, SetStateAction, SyntheticEvent } from 'react';
import type { FetchQueryAdapter } from '@jini-ai/core/fetch';
import type { Translate } from '@jini-ai/core/text';
import type { MediaProviderCatalogPolicy, MediaProviderOption } from '@jini-ai/core';
import type { UserFacingError } from '@jini-ai/core';
import type { AdminMediaProvidersKit } from './kit-media-providers.js';
import type { AdminSurfaceProtocolKit } from './kit-admin-surfaces.js';
import type { SidebarCustomizationKit } from './components/sidebar-customization-kit.js';
import type { AdminPluginProviderSettingField } from '../screens/plugins/api/plugins-api.types.js';
import type { ByokConfig, ExecutionConfig } from '@jini-ai/core/contracts/execution';
import type { CreateExecutionPortOptions, CursorPages, ExecutionCredentialController, ExecutionCredentialEffects, ExecutionCredentialPort, ExecutionCredentialView,
  ExecutionProbeTransport, FolderPathDropPort, HtmlPreviewPort, HtmlPreviewState, KitSaveState, SettingsSlice, SettingsSliceOptions, SourceConfigItem, SourceFieldSpec,
  UseExecutionCredentialInput, PackageFileTreeController, PackageFileTreeInput } from './kit-ui-types.js';
import type { ExecutionPort, ProviderPreset } from '@jini-ai/core/contracts/execution';
import type { QueryKey } from '@jini-ai/core/fetch';

import type { KitAttrs, AgentAttrsPort, DialogProps, KitConfirmDialogProps, WidgetSelectOption, TabBarTab, HtmlEditorProps, HtmlEditorTarget, InteractiveHtmlEditorHandle, Locale, SettingsDialogTab, AdminKitComponents, KitCodeHighlighter } from './kit-components.js';
import { resolveAdminKit, scopeAdminKit, type AdminKitInput } from './kit-validation.js';
export type * from './kit-components.js';

/* ---------- hooks ---------- */
type Action = (required: Record<string, never>, optional?: Record<string, never>) => void;
export interface AgentControlProps {
  readonly agentHandle?: string | false | undefined; readonly 'data-agent-element'?: string | undefined;
  readonly 'data-agent-private'?: string | boolean | undefined; readonly 'data-agent-page'?: string | undefined;
}
export interface DirtyGuard {
  isDirty: boolean;
  confirmLeave: (required?: Record<string, never>, optional?: { unsavedBeyondTracked?: boolean }) => boolean;
}
export type DirtyGuardHostPort = Pick<Window, 'addEventListener' | 'removeEventListener' | 'confirm'>;
export interface SettlementGeneration { next: () => number; isCurrent: (required: { generation: number }) => boolean }
/** The fields of the host's confirm view model admin's ConfirmDialog reads. */
export interface ConfirmControllerView {
  readonly pending: boolean; readonly error: ReactNode;
  readonly cancel: { readonly attrs?: KitAttrs; readonly onPress?: Action };
  readonly confirm: { readonly attrs?: KitAttrs; readonly onPress?: Action };
  requestDismiss(required: { reason: 'cancel-button' | 'escape' | 'backdrop' | 'close' }, optional?: Record<string, never>): boolean;
}
export interface NativeDialogView {
  readonly titleId: string;
  readonly props: {
    readonly ref: RefObject<HTMLDialogElement | null>;
    readonly onCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
    readonly onClick: (event: MouseEvent<HTMLDialogElement>) => void;
  };
}
export interface TabBarKeyboardHandlers { onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void }
/** Runs writes one at a time (per `key`), so a later save never lands before an earlier one. */
export interface SerialWrites { run<T>(required: { task: () => Promise<T> }, optional?: { key?: string }): Promise<T> }
export interface CodeWrapController { wrap: boolean; toggleWrap: () => void }
export interface InfoTipController {
  open: boolean; placement: 'above' | 'below'; coords: { top: number; left: number; arrowLeft?: number | undefined };
  iconRef: RefObject<HTMLSpanElement | null>; bubbleRef?: RefObject<HTMLSpanElement | null>;
  show: () => void; hide: () => void; leave: () => void; toggle: () => void;
  pointerDown?: (e: { pointerType: string }) => void; handleIconKeyDown: (e: ReactKeyboardEvent<HTMLSpanElement>) => void;
}
/** Fixed viewport coordinates for a dropdown panel; exactly one of `top`/`bottom` anchors it. */
export interface PanelPosition { top?: number | undefined; bottom?: number | undefined; left: number; width: number; maxHeight: number }
export interface PanelPositionController {
  position: PanelPosition | null; setPosition: Dispatch<SetStateAction<PanelPosition | null>>; updatePosition: () => void;
}
/** The searchable listbox's state and handlers (options use `WidgetSelectOption`, the host's admin-widgets option row). */
export interface SelectDropdownController {
  open: boolean; query: string; setQuery: Dispatch<SetStateAction<string>>; highlightedIndex: number;
  setHighlightedIndex: Dispatch<SetStateAction<number>>; position: PanelPosition | null;
  triggerRef: RefObject<HTMLButtonElement | null>; panelRef: RefObject<HTMLDivElement | null>; searchInputRef: RefObject<HTMLInputElement | null>;
  optionRefs: RefObject<Map<number, HTMLLIElement>>; listboxId: string; showSearch: boolean; filtered: WidgetSelectOption[];
  selectedOption: WidgetSelectOption | null; openPanel: () => void; closePanel: (required: { refocusTrigger: boolean }) => void;
  selectOption: (option: WidgetSelectOption) => void; handleTriggerKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  handlePanelKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void; optionId: (index: number) => string;
}
/** The tabbed-dialog controller fields admin reads; the UI library's controller carries more. */
export interface TabbedDialogView { activeTabId: string | null; setActiveTabId: (tabId: string) => void }
export interface KitClipboardPort { copyText(text: string): Promise<boolean> }
/** A copy action plus its short-lived "copied" flag. */
export interface CopyToClipboardController { copied: boolean; copy: (text: string) => Promise<boolean> }
/**
 * The host's bound admin locale hook: zero inputs, the current locale out. The host builds it once
 * from `useAdminLocale` (`@jini-ai/admin/shell/hooks/use-admin-locale.hooks`) and passes the same
 * function here and to every mount that declares a required `useAdminLocaleHook` prop.
 */
export type UseAdminLocaleHook = (required: Record<string, never>, optional?: Record<string, never>) => string;

export interface AdminKitHooks {
  /** The operator's admin locale; see {@link UseAdminLocaleHook}. */
  useAdminLocale: UseAdminLocaleHook;
  useAgentHandle(required: AgentControlProps, optional?: Record<string, never>): string | undefined;
  useFocusTrap(required: { containerRef: RefObject<HTMLElement | null> }, optional?: { active?: boolean | undefined }): void;
  useDirtyGuard<T>(required: { current: T; original: T | null }, optional?: { translate?: Translate | undefined; host?: DirtyGuardHostPort | undefined }): DirtyGuard;
  useSettlementGeneration(): SettlementGeneration;
  useConfirmController(required: KitConfirmDialogProps, optional?: { agent?: AgentAttrsPort }): ConfirmControllerView;
  useNativeDialog(required: DialogProps, optional?: { initialFocus?: () => void; document?: Pick<Document, 'activeElement'> }): NativeDialogView;
  /** The UI library's translator (its locale context), distinct from any chat translator the host has. */
  useT(): KitTranslator;
  useTabBarKeyboard(required: { tabs: readonly TabBarTab[]; activeId: string; onChange: (id: string) => void }, optional?: Record<string, never>): TabBarKeyboardHandlers;
  useSerialWrites(): SerialWrites;
  useCodeWrap(): CodeWrapController;
  /** The package-files tree's expansion, focus and keys (the host's agent-plugins hook); `locale` orders siblings the way the host sorts. */
  useAgentPluginFileTree(required: PackageFileTreeInput, optional?: { locale?: string | string[] | undefined }): PackageFileTreeController;
  useInfoTip(required?: Record<string, never>, optional?: { placement?: 'top' | 'bottom' | undefined }): InfoTipController;
  usePanelPosition(required: {
    open: boolean; triggerRef: RefObject<HTMLButtonElement | null>; panelRef: RefObject<HTMLDivElement | null>;
    searchInputRef: RefObject<HTMLInputElement | null>; showSearch: boolean; onOutOfView: () => void;
  }, optional?: Record<string, never>): PanelPositionController;
  useSelectDropdown(required: { value: string; onChange: (value: string) => void; options: WidgetSelectOption[] },
    optional?: { disabled?: boolean | undefined }): SelectDropdownController;
  useTabbedDialog(required: { tabs: readonly SettingsDialogTab[]; initialActiveTabId?: string | undefined }, optional?: Record<string, never>): TabbedDialogView;
  /** `copied` turns true after a successful copy and back to false after `resetMs`. */
  useCopyToClipboard(clipboard: KitClipboardPort, resetMs?: number): CopyToClipboardController;
  /** Reads the admin-stored execution credential and saves/migrates it; the host supplies the port and effects. */
  useExecutionCredential<TStored extends ExecutionCredentialView>(required: UseExecutionCredentialInput & {
    port: ExecutionCredentialPort<TStored>; effects: ExecutionCredentialEffects<TStored>;
  }, optional?: Record<string, never>): ExecutionCredentialController<TStored>;
  /** One settings slice: loaded once, saved after a debounce, refreshed when another slice publishes its namespace. */
  useSettingsSlice<T>(options: SettingsSliceOptions<T>): SettingsSlice<T>;
  useStandingDraftAutosave(deps: StandingDraftAutosaveOptions, options?: Record<string, never>): StandingDraftAutosaveController;
  /** `useCopyToClipboard` over the browser's own clipboard. */
  useWiredCopyToClipboard(resetMs?: number): CopyToClipboardController;
  /** Cursor-paged list: re-fetches from the first page when the filters change. */
  useCursorPages<Filters, Item>(required: {
    key: (required: { filters: Filters }) => QueryKey;
    fetchPage: (required: { filters: Filters }, optional?: { cursor?: string | undefined }) => Promise<{ items: Item[]; nextCursor: string | null }>;
    initialFilters: Filters;
  }, optional?: Record<string, never>): CursorPages<Filters, Item>;
  /** The UI library's locale context: the active locale, its setter and the translator. */
  useI18n(): { locale: Locale; setLocale: (next: Locale) => void; t: KitTranslator };
  useDebouncedHtmlPreview(required: { source: string; render: HtmlPreviewPort }, optional?: { revision?: string; delayMs?: number }): HtmlPreviewState;
}
/** A translator with optional interpolation variables, as the UI library's `useT` returns. */
export type KitTranslator = (key: string, vars?: Readonly<Record<string, string | number>>) => string;

/* ---------- fetch-query (core's adapter + the scope hook) ---------- */
export interface AdminQueryKit extends FetchQueryAdapter {
  useFetchQueryScope(required: { owner: object }, optional?: Record<string, never>): number;
}

/* ---------- theme (admin is ui/theme's only Jini consumer: shapes restated, DESIGN B4) ---------- */
export interface AdminThemeColors {
  readonly primary: string; readonly primaryInk: string; readonly bg: string; readonly surface: string; readonly text: string;
  readonly muted: string; readonly border: string; readonly danger: string; readonly success: string; readonly warning: string;
}
export interface AdminTheme {
  readonly name: string;
  readonly fonts: { readonly body: string; readonly heading: string; readonly mono?: string; readonly load?: readonly string[] };
  readonly light: AdminThemeColors; readonly dark: AdminThemeColors; readonly radius?: string; readonly density?: number;
}
export type ColorScheme = 'light' | 'dark';
export type ColorSchemePreference = ColorScheme | 'system';
export type MatchMediaPort = (query: string) => {
  readonly matches: boolean;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
};
export type AdminThemeTarget = Pick<HTMLElement, 'style' | 'getAttribute' | 'setAttribute' | 'removeAttribute'>;
export type AdminThemeDocument = Pick<Document, 'head' | 'createElement' | 'baseURI'>;
export interface AdminThemeKit {
  applyAdminTheme(required: { readonly theme: AdminTheme }, optional: {
    readonly target: AdminThemeTarget; readonly document: AdminThemeDocument; readonly themeMode?: 'inline' | 'stylesheet';
  }): () => void;
  resolveColorScheme(required: { readonly preference: ColorSchemePreference }, optional?: { readonly matchMedia?: MatchMediaPort }): ColorScheme;
  readonly defaultAdminTheme: AdminTheme;
}

/* ---------- plain values (data the UI library owns; injected so admin imports no UI package) ---------- */
/** Locale code -> settings-dialog dictionary (key -> translated string). */
export type KitDictionaries = Readonly<Partial<Record<string, Readonly<Record<string, string>>>>>;
export interface KitNotificationsPreferences {
  readonly soundEnabled: boolean; readonly successSoundId: string; readonly failureSoundId: string; readonly desktopEnabled: boolean;
}
type BackupPrincipal = { principalId?: string | null | undefined };
/** The local-tab mirror of an unsaved draft; a `null` principal skips storage entirely. */
export interface StandingDraftLocalBackup {
  write: (required: { entryId: string; draft: StandingDraftAutosaveInput; savedAt: string }, optional?: BackupPrincipal) => void;
  read: (required: { entryId: string }, optional?: BackupPrincipal) => StandingDraftAutosaveSnapshot | null;
  clear: (required: { entryId: string }, optional?: BackupPrincipal) => void;
}
/** One published failure at a time; `reset()` bumps the generation so a stale publish is dropped. */
export interface FailureChannel {
  publish(input: { failure: UserFacingError; generation?: number }): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): UserFacingError | null;
  getGeneration(): number;
  reset(): void;
}
/** The slice of `document` a visibility-aware interval reads. */
export interface VisibilitySource {
  readonly visibilityState: 'hidden' | 'visible';
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}
/* ---------- restated shapes (A-K2-0c) ---------- */
/** A settings slice's save status (the UI library's panel-kit shape). */
export type SaveState = KitSaveState;
/** The host's notifications preferences (same shape as {@link KitNotificationsPreferences}). */
export type NotificationsPreferences = KitNotificationsPreferences;
/** How a conversation title was produced; decides whether it is shown as saved or re-derived. */
export type KitConversationTitleSource = 'fallback' | 'generated' | 'manual';
export interface AdminKitValues extends AdminSurfaceProtocolKit {
  /** Whether a plugin provider setting must be filled given the other entered values. */
  readonly isProviderSettingRequired: (required: { field: Pick<AdminPluginProviderSettingField, 'required' | 'requiredUnless' | 'requiredWhen'>; values: Readonly<Record<string, unknown>> },
    optional?: Record<string, never>) => boolean;
  readonly SETTINGS_DIALOG_DICTIONARIES: KitDictionaries;
  readonly DEFAULT_NOTIFICATIONS_PREFERENCES: KitNotificationsPreferences;
  /** The waits between retries while the host is unreachable. */
  readonly UNREACHABLE_RETRY_DELAYS_MS: readonly number[];
  /** The principal id a local-tab draft backup is saved under. */
  readonly LOCAL_BACKUP_PRINCIPAL_ID: string;
  /** The MCP-UI sandbox proxy as an opaque-origin `data:` URL with the host origin baked in. */
  readonly buildSandboxProxyDataUrl: (required: { hostOrigin: string }, optional?: Record<string, never>) => string;
  /** Idempotent native `<dialog>` open/close with the attribute fallback for DOMs without `showModal`. */
  readonly openLightboxDialog: (dialog: HTMLDialogElement) => void;
  readonly closeLightboxDialog: (dialog: HTMLDialogElement) => void;
  /** Roving tabindex for a TabBar tab: 0 for the active (or first enabled) tab, -1 otherwise. */
  readonly resolveTabBarTabIndex: (required: { tabs: readonly TabBarTab[]; activeId: string; tab: TabBarTab }, optional?: Record<string, never>) => 0 | -1;
  readonly hasPermission: (required: { permissions: readonly string[]; permission: string }) => boolean;
  readonly standingDraftRecoveryMessage: (required: { draft: StandingDraftAutosaveSnapshot; t: (key: string) => string; serverUpdatedAt?: string },
    optional?: { formatSavedAt?: (iso: string) => string }) => string;
  readonly createStandingDraftLocalBackup: (required: {
    keyPrefix: string; getStorage: (required: Record<string, never>, optional?: Record<string, never>) => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  }, optional?: Record<string, never>) => StandingDraftLocalBackup;
  readonly createFailureChannel: (required: Record<string, never>, optional?: { onPublish?: (input: { failure: UserFacingError }) => void }) => FailureChannel;
  /** The requested tab when it is present, else the first tab, else null. */
  readonly resolveInitialActiveTabId: <T extends SettingsDialogTab>(required: { tabs: readonly T[] }, optional?: { initialTabId?: string | null | undefined }) => string | null;
  readonly findActiveTab: <T extends SettingsDialogTab>(required: { tabs: readonly T[]; activeTabId: string | null }, optional?: Record<string, never>) => T | undefined;
  /** Black or white, whichever reads on the given hex background. */
  readonly readableTextColor: (required: { hex: string }, optional?: Record<string, never>) => string;
  /** Whether an external refresh may replace a settings slice's value right now. */
  readonly canAcceptRefresh: (required: { timerPending: boolean; hasUnsavedEdits: boolean; mounted: boolean; commitsUnchanged: boolean }, optional?: Record<string, never>) => boolean;
  readonly mergeSaveStates: (required: { states: readonly SaveState[] }, optional?: Record<string, never>) => SaveState;
  /** Debounce (ms) for text fields in a settings slice. */
  readonly SAVE_DEBOUNCE_MS: number;
  /** Runs `tick` every `periodMs` while the document is visible; returns the stop function. */
  readonly startVisibleInterval: (required: { tick: () => void; periodMs: number }, optional?: { doc?: VisibilitySource }) => () => void;  /** Execution-config writers: switch the selected agent, set its model or its reasoning level, returning the next config. */
  readonly nextConfigForAgentSelect: (required: { config: ExecutionConfig; agentId: string }, optional?: Record<string, never>) => ExecutionConfig;
  readonly nextConfigForAgentModel: (required: { config: ExecutionConfig; agentId: string; model: string }, optional?: Record<string, never>) => ExecutionConfig;
  readonly nextConfigForAgentReasoning: (required: { config: ExecutionConfig; agentId: string; reasoning: string }, optional?: Record<string, never>) => ExecutionConfig;
  /** The preset the BYOK config points at, or null when it matches none. */
  readonly resolveSelectedPreset: (required: { presets: readonly ProviderPreset[]; config: ByokConfig }, optional?: Record<string, never>) => ProviderPreset | null;
  readonly createExecutionHttpAdapter: (required: { transport: ExecutionProbeTransport }, optional?: Record<string, never>) => {
    createPort: (required?: Record<string, never>, options?: CreateExecutionPortOptions) => ExecutionPort;
    resetDetectionCache: (required?: Record<string, never>, optional?: Record<string, never>) => void;
  };
  /** The response's `data`, or a plain-words error naming the call site when it is missing. */
  readonly requireExecutionResponseData: <T>(required: { response: { data?: T | null } | null | undefined; callSite: string }, optional?: Record<string, never>) => T;
  /** Runs `load`, retrying on the host's unreachable delays while `isUnreachable` says the failure is a lost connection. */
  readonly retryWhileUnreachable: <T>(required: { load: () => Promise<T>; signal: AbortSignal; isUnreachable: (error: unknown) => boolean },
    optional?: { delaysMs?: readonly number[]; wait?: (required: { ms: number; signal: AbortSignal }) => Promise<void> }) => Promise<T>;
  readonly createBrowserViewerClipboard: () => KitClipboardPort;
  /** The folder paths of the dropped files, through the host's path port. */
  readonly folderPathsFromDataTransfer: (required: { dataTransfer: DataTransfer; port: FolderPathDropPort }, optional?: Record<string, never>) => string[];
  readonly findEditorBlockOpening: (required: { html: string; target: HtmlEditorTarget }, optional?: object) => { start: number; end: number; openingTag: string } | undefined;
  readonly isEditorSourceError: (required: { error: unknown }, optional?: object) => boolean;
  readonly resolveAccentColor: (required: { value: unknown }) => string;
  readonly normalizeAccentColor: (required: { value: unknown }) => string | null;
  readonly resolveSelectTriggerLabel: (required: { selectedOption: WidgetSelectOption | null; placeholder: string | undefined },
    optional?: { t?: Translate | undefined }) => { text: string; className: string };
  readonly infoTipBubbleStyle: (coords: { top: number; left: number; arrowLeft?: number | undefined }) => CSSProperties;
  /** Markdown to HTML that is safe to inject (scripts and event handlers stripped). */
  readonly renderMarkdownToSafeHtml: (markdown: string) => string;
  readonly sourceDisplayLabel: (required: { source: SourceConfigItem; fieldSpecs: readonly SourceFieldSpec[] }, optional?: Record<string, never>) => string;
}

/** The host's execution contract lives in core; admin re-exports it by name so screens import one kit. */
export type {
  ApiProtocol,
  ByokConfig,
  ByokProviderCredentials,
  ExecutionCardAgent,
  ExecutionConfig,
  ExecutionMode,
  ExecutionPort,
  LocalCliConfig,
  ProviderPreset,
} from '@jini-ai/core/contracts/execution';
export type { DetectedAgent } from '@jini-ai/core/contracts/site/agent-runtime';
export type { FetchQueryEnvironmentPort, QueryKey } from '@jini-ai/core/fetch';
export type { AddSourceInput, AddSourceResult, CreateExecutionPortOptions, CursorPages, ExecutionCredentialController, ExecutionCredentialEffects,
  ExecutionCredentialPatch, ExecutionCredentialPort, ExecutionCredentialView, ExecutionProbeFlags, ExecutionProbeTransport, FolderPathDropPort,
  HtmlPreviewPort, HtmlPreviewState, MemoryConfigFlagKey, MemoryEntrySummary, MemoryExtractionPhase, MemoryExtractionProvider, MemoryExtractionRecord,
  MemoryExtractionSkipReason, MemoryType, PrivacyConsentState, SecretInputProps, SearchableModelSelectProps, SeeMoreProps, FileDropzoneProps, SettingsRefreshScope, SettingsSlice, SettingsSliceOptions, SettingsSliceRefreshPort,
  SourceConfigDependencies, SourceConfigItem, SourceConfigPort, SourceFieldKind, SourceFieldOption, SourceFieldSpec, SourceFieldValues,
  SourceTestResult, SourceUpdateInput, TelemetryPreferences, UseExecutionCredentialInput, PackageFileTreeController, PackageFileTreeInput, PackageFileTreeRowView } from './kit-ui-types.js';
/** The standing-draft autosave's port, controller and options (the UI library's panel-kit shapes). */
export interface StandingDraftAutosavePort {
  getBackupPrincipalId?: (required: Record<string, never>, optional?: Record<string, never>) => string | null;
  putAutosave(required: { id: string; draft: StandingDraftAutosaveInput }, options?: { keepalive?: boolean }): Promise<{ applied: boolean }>;
  getAutosave(required: { id: string }, optional?: Record<string, never>): Promise<{ autosave: StandingDraftAutosaveSnapshot | null }>;
  readDraftRecoveryBasis?: ReadDraftRecoveryBasis;
  discardAutosave(required: { id: string }, optional?: Record<string, never>): Promise<{ ok: boolean }>;
}
export interface StandingDraftAutosaveController {
  recoverableDraft: StandingDraftAutosaveSnapshot | null; staleBasis: StandingDraftStaleBasis | null; dismissRecoverable: () => void;
  scheduleAutosave: (draft: StandingDraftAutosaveInput) => void;
  clearStandingDraft: (required?: Record<string, never>, optional?: { keepOnFailure?: boolean }) => Promise<{ discarded: boolean }>;
  supersedeBasis: (baseVersion: number) => void;
  preserveFailedSave: (required: { error: unknown; draft: StandingDraftAutosaveInput }, optional?: Record<string, never>) => void;
}
export interface StandingDraftAutosaveOptions {
  port: StandingDraftAutosavePort; backup: StandingDraftLocalBackup; entryId: string | null; enabled: boolean; serverUpdatedAt?: string | undefined;
}

/* ---------- chat (the host's chat library: its translator and the run posters; shapes restated) ---------- */
export type {
  A2uiSurfaceCardProps,
  AgentEvent,
  ChatAttachment,
  ChatMessage,
  ChatPaneAgent,
  ChatPaneAgentOption,
  ChatPaneAgentSelection,
  ChatPaneRuntimeAccess,
  ChatPaneComposerHandle,
  ChatPaneWorkingDirectoryAccess,
  ChatRole,
  ChatRunStatus,
  ChatTransport,
  ExtEventCall,
  ExtEventRenderProps,
  FabPositionInput,
  FabPositionResult,
  FeedbackChange,
  I18nAdapter,
  KitA2uiActionDeliveryOutcome,
  KitA2uiActionPosterInput,
  KitChatAttachment,
  KitChatTranslator,
  KitDeliverMidRunMessage,
  KitDeliverTypedAnswer,
  KitMidRunMessageDelivery,
  KitPosterRequestOptions,
  KitRedactUserText,
  KitSecretRedactionSignal,
  KitTypedAnswerDelivery,
  KitUserTextRedactionOptions,
  ReattachRunOptions,
  RunHandlers,
  SecretRedactionSignal,
  StartRunInput,
  ToolResultMediaBlock,
} from './kit-chat-types.js';
export type { AgentInventoryEntry, AgentInventorySnapshot, AgentInventorySnapshotArgs, AssistantChatsClient, AssistantChatsClientPorts, AssistantChatsPort, AssistantConversation,
  AttemptResult, ChatAttachmentValidatorInput, ChatAttachmentValidatorOptions, ComposerDiscoveryArgument, ComposerDiscoveryGroup, ComposerDiscoveryItem, ComposerDiscoveryOutcome,
  ComposerDiscoverySelection, DeliverTypedAnswer, DurableRunBinding, DurableSubscriptionPorts, ExtEventRenderer, ExtEventRendererOptions,
  ExtEventRendererRegistry, ExtEventSlotKey, LastConversationStorage, LastConversationStore, MessageSaveResult, SaveFailureInput, SaveOutcome, UseAssistantChats, UserTextRedactionOptions } from './kit-chat-types.js';
export type { FrontendSessionBridge, KitByokRuntimeSummary, KitChatPaneAgentBridgeAccess, KitChatPaneAgentControlOptions, KitChatPaneAgentToolAction, KitChatPaneAttachmentUploadOptions,
  KitChatPaneComposerSlots, KitChatPaneProps, KitChatPaneRunContext, KitChatPermissionsPort, KitChatSettingsDialogProps, KitChatSettingsSection, KitChatSettingsSegmentedProps,
  KitA2uiSurfaceCardProps, KitConversationListHooks, KitConversationListItem, KitConversationListProps, KitDaemonAttachmentUploaderOptions, KitJiniChatProviderProps,
  KitMcpUiSurfaceCardProps, KitMcpUiToolCall, KitSurfaceExpiryClock, KitToolCallDisplay, KitUploadAttachments } from './kit-chat-component-types.js';
import type { KitA2uiSurfaceCardProps, KitChatPaneProps, KitChatSettingsDialogProps, KitChatSettingsSegmentedProps, KitConversationListProps, KitDaemonAttachmentUploaderOptions,
  KitJiniChatProviderProps, KitMcpUiSurfaceCardProps, KitUploadAttachments } from './kit-chat-component-types.js';
import type { ChatAttachment, ChatMessage, ChatPaneAgent, ChatPaneAgentSelection, ChatRunStatus, FabPositionInput, FabPositionResult, KitA2uiActionDeliveryOutcome, KitA2uiActionPosterInput, KitChatTranslator, KitDeliverMidRunMessage, KitDeliverTypedAnswer, KitPosterRequestOptions, KitUserTextRedactionOptions } from './kit-chat-types.js';
import type { AgentInventoryEntry, AgentInventorySnapshot, AgentInventorySnapshotArgs, AssistantChatsClient, AssistantChatsClientPorts, ChatAttachmentValidatorInput, ChatAttachmentValidatorOptions, ExtEventRendererRegistry, LastConversationStorage, LastConversationStore } from './kit-chat-types.js';

export interface AdminKitChat {
  /** The chat translator hook. Screens receive it as an injected hook prop (`useChatT`), never a direct import. */
  useT(): KitChatTranslator;
  createMidRunMessagePoster(required: { baseUrl: string; fetch: typeof globalThis.fetch },
    optional?: KitUserTextRedactionOptions & KitPosterRequestOptions): KitDeliverMidRunMessage;
  createTypedAnswerPoster(required: { baseUrl: string; fetch: typeof globalThis.fetch; toolName: string },
    optional?: KitUserTextRedactionOptions & KitPosterRequestOptions & { readonly path?: string }): KitDeliverTypedAnswer;
  createA2uiActionPoster(required: KitA2uiActionPosterInput, optional?: KitPosterRequestOptions)
    : (runId: string | undefined, message: unknown) => Promise<KitA2uiActionDeliveryOutcome>;
  /** The chat FAB's drag/persist position hook. */
  useFabPosition(required: FabPositionInput, optional?: Record<string, never>): FabPositionResult;
  /** Normalizes a requested agent/model/effort against the inventory, as the chat pane does. */
  resolveChatPaneSelection(required: { agents: readonly ChatPaneAgent[]; requested: ChatPaneAgentSelection }, optional?: Record<string, never>): ChatPaneAgentSelection;
  /** The title to display for a conversation, or null when it has none yet. */
  conversationTitleForDisplay(required: { title: string | null; titleSource: KitConversationTitleSource; firstPrompt?: string | undefined }, optional?: Record<string, never>): string | null;
  /** The heuristic title derived from a first prompt. */
  deriveConversationTitle(required: { prompt: string }, optional?: Record<string, never>): string;
  /** One transcript slot per MCP-UI surface / mid-run user message; `undefined` when the event carries no id. */
  mcpUiSurfaceSlotKey(required: { data: unknown }, optional?: Record<string, never>): string | undefined;
  midRunUserMessageSlotKey(required: { data: unknown }, optional?: Record<string, never>): string | undefined;
  /** The ext-event names those slots render under. */
  readonly MCP_UI_EXT_EVENT_NAME: string;
  readonly MID_RUN_USER_MESSAGE_EXT_EVENT_NAME: string;
  /** The chat library's own copy shown after a typed secret was redacted, and the credential-card guidance line. */
  readonly SECRET_REDACTED_NOTICE: string;
  readonly CREDENTIAL_CARD_GUIDANCE: string;
  /** True for a run status that will not change again (succeeded, failed or canceled). */
  isTerminalRunStatus(required: { status: ChatRunStatus | undefined }, optional?: Record<string, never>): boolean;
  /** A private registry of ext-event renderers (the host builds one per dock instead of using the library's shared one). */
  createExtEventRendererRegistry(required?: Record<string, never>, optional?: Record<string, never>): ExtEventRendererRegistry;
  /** Remembers which conversation was last open under `scope`; `storage: null` disables persistence. */
  createLastConversationStore(required: { scope: string }, optional?: { storage?: LastConversationStorage | null }): LastConversationStore;
  /** The saved-conversation hook and its save/retry helpers, over the host's ports. */
  createAssistantChatsClient(required: { ports: AssistantChatsClientPorts }, optional?: Record<string, never>): AssistantChatsClient;
  /** Session-scoped cache of the last agent list, under the host's storage key. */
  createAgentInventorySnapshot<T extends AgentInventoryEntry>(required: AgentInventorySnapshotArgs, optional?: Record<string, never>): AgentInventorySnapshot<T>;
  /** Reads a conversation's messages, reusing the last answer when the host reports it unchanged. */
  createConditionalHistoryRead(required: {
    read: (required: { conversationId: string }, optional: { version?: string | undefined }) => Promise<{ messages?: ChatMessage[]; version?: string | undefined; unchanged?: boolean }>;
  }, optional?: Record<string, never>): (required: { conversationId: string }, optional?: Record<string, never>) => Promise<ChatMessage[]>;
  /** Drops attachments whose files no longer exist on the host. */
  createChatAttachmentValidator(required: ChatAttachmentValidatorInput, optional?: Omit<ChatAttachmentValidatorOptions, 'fetchImpl'>)
    : (attachments: readonly ChatAttachment[]) => Promise<readonly ChatAttachment[]>;
  /** The chat pane, its settings dialog and provider, the conversation switcher and the two ext-event cards (props restated; see `kit-chat-component-types.ts`). */
  ChatPane: ComponentType<KitChatPaneProps>;
  ChatSettingsDialog: ComponentType<KitChatSettingsDialogProps>;
  JiniChatProvider: ComponentType<KitJiniChatProviderProps>;
  /** Supply ChatDockHeader for the shared title and action layout. Older kits keep their existing row. */
  ChatDockHeader?: ComponentType<{ className?: string; title?: ReactNode; children?: ReactNode }>;
  ConversationList: ComponentType<KitConversationListProps>;
  ChatSettingsSegmented: ComponentType<KitChatSettingsSegmentedProps>;
  McpUiSurfaceCard: ComponentType<KitMcpUiSurfaceCardProps>;
  A2uiSurfaceCard: ComponentType<KitA2uiSurfaceCardProps>;
  /** Uploads composer files to the daemon's attachment route; `baseUrl: ''` keeps the same-origin proxy. */
  createDaemonAttachmentUploader(required: { baseUrl: string; fetch: typeof globalThis.fetch }, optional?: KitDaemonAttachmentUploaderOptions): KitUploadAttachments;
}

/** A host can bind its path tree with its own hook, keeping the view library outside this package. */
export interface AdminFileTreeProps {
  readonly paths: readonly string[];
  readonly label: string;
  readonly selectedPath: string | null;
  readonly locale: string | string[];
  onOpen(required: { path: string }): void;
  rowAttributes(required: { rows: readonly { path: string; kind: 'file' | 'folder' }[] }): readonly Readonly<Record<`data-${string}`, string | undefined>>[];
}

export interface AdminKit {
  /** Optional for existing hosts which supply only useAgentPluginFileTree. */
  readonly fileTree?: { readonly FileTree: ComponentType<AdminFileTreeProps> };
  /**
   * Colors the source in the package-files viewer, which hands it to `components.CodeWithLines`.
   * Usually `createCodeHighlighter()` from `@jini-ai/ui/renderers` (needs the optional `shiki` peer).
   * Plain text when absent. Keep one instance per host: it owns its grammar engine and cache.
   */
  readonly codeHighlighter?: KitCodeHighlighter | undefined;
  readonly components: AdminKitComponents;
  readonly hooks: AdminKitHooks;
  readonly query: AdminQueryKit;
  readonly mediaProviders: AdminMediaProvidersKit;
  readonly theme: AdminThemeKit;
  readonly values: AdminKitValues;
  readonly chat: AdminKitChat;
  /** Only used by hosts that opt into customizable sidebar ordering. */
  readonly sidebarCustomization?: SidebarCustomizationKit;
}

/* ---------- provider ---------- */
const AdminKitContext = createContext<AdminKit | null>(null);

/** Mount once at the host root. The first kit is kept: hook slots must not change identity. */
export function AdminKitProvider(required: { kit: AdminKitInput; children: ReactNode }) {
  const [kit] = useState(() => resolveAdminKit(required.kit));
  return <AdminKitContext.Provider value={kit}>{required.children}</AdminKitContext.Provider>;
}

export function useAdminKit(): AdminKit {
  const kit = useContext(AdminKitContext);
  if (!kit) throw new Error('@jini-ai/admin screens need <AdminKitProvider kit={...}> above them. '
    + 'The host builds the kit from its UI library and mounts it once at its root.');
  return kit;
}

/** Override component bindings within a screen. Remount the provider to change bindings. */
export function AdminScreenKitProvider({ components, children, useAdminKitHook = useAdminKit }: {
  components: Partial<AdminKitComponents>;
  children: ReactNode;
  useAdminKitHook?: typeof useAdminKit;
}) {
  const inherited = useAdminKitHook();
  const [kit] = useState(() => scopeAdminKit(inherited, components));
  return <AdminKitContext.Provider value={kit}>{children}</AdminKitContext.Provider>;
}

/** For a slot with a built-in fallback: null instead of a throw when nothing provides a kit. */
export function useOptionalAdminKit(): AdminKit | null { return useContext(AdminKitContext); }

/**
 * Keeps the surrounding `I18nProvider` on the screen's locale without remounting the screen, which
 * `key={locale}` did, dropping every open tab and unsaved field. Mount inside the provider.
 * Renders nothing.
 */
export function LocaleSync({ locale, useAdminKitHook = useAdminKit }: { locale: string; useAdminKitHook?: typeof useAdminKit }) {
  const { locale: activeLocale, setLocale } = useAdminKitHook().hooks.useI18n();
  useEffect(() => {
    if (activeLocale !== locale) setLocale(locale);
  }, [locale, activeLocale, setLocale]);
  return null;
}

/* ---------- same-name facades: moved/repointed code changes only its import line ---------- */
type RequiredSlot = Exclude<keyof AdminKitComponents, 'LoadFailureNotice' | 'HtmlEditor'>;
function slot<K extends RequiredSlot>(name: K): AdminKitComponents[K] & ComponentType<ComponentProps<AdminKitComponents[K]> & { useAdminKitHook?: typeof useAdminKit }> {
  const Slot = forwardRef<unknown, ComponentProps<AdminKitComponents[K]> & { useAdminKitHook?: typeof useAdminKit }>(function AdminKitSlot({ useAdminKitHook = useAdminKit, ...props }, ref) {
    const Impl = useAdminKitHook().components[name] as ComponentType<Record<string, unknown>>;
    return <Impl {...(props as Record<string, unknown>)} ref={ref} />;
  });
  Slot.displayName = `AdminKit.${name}`;
  return Slot as unknown as AdminKitComponents[K] & ComponentType<ComponentProps<AdminKitComponents[K]> & { useAdminKitHook?: typeof useAdminKit }>;
}
export const Button = slot('Button');
export const IconButton = slot('IconButton');
export const TextField = slot('TextField');
export const TextArea = slot('TextArea');
export const Select = slot('Select');
export const Switch = slot('Switch');
export const Dialog = slot('Dialog');
export const ConfirmDialog = slot('ConfirmDialog');
export const Tabs = slot('Tabs');
export const Menu = slot('Menu');
export const Notice = slot('Notice');
export const Spinner = slot('Spinner');
export const Badge = slot('Badge');
export const InfoTip = slot('InfoTip');
export const Lightbox = slot('Lightbox');
export const WidgetSelect = slot('WidgetSelect');
export const TabBar = slot('TabBar');
export const HtmlEditor = forwardRef<InteractiveHtmlEditorHandle, Omit<HtmlEditorProps, 'ref'> & { useAdminKitHook?: typeof useAdminKit }>(function AdminKitHtmlEditor({ useAdminKitHook = useAdminKit, ...props }, ref) {
  const Editor = useAdminKitHook().components.HtmlEditor;
  // The independently mounted visual editor can be absent while the host still offers HTML source editing.
  if (!Editor) {
    const message = "Visual HTML editing is unavailable.";
    return <p className="notice" role="status">{props.translate?.(message) ?? message}</p>;
  }
  return <Editor {...props} ref={ref} />;
});
export const ErrorNotice = slot('ErrorNotice');
export const Icon = slot('Icon');
export const RemixIcon = slot('RemixIcon');
export const Toast = slot('Toast');
export const I18nProvider = slot('I18nProvider');
export const SettingsDialogShell = slot('SettingsDialogShell');
export const CodeWithLines = slot('CodeWithLines');
export const CodeWrapToggle = slot('CodeWrapToggle');
export const PreviewModalShell = slot('PreviewModalShell');
export const SecretInput = slot('SecretInput');
export const SeeMore = slot('SeeMore');
export const SearchableModelSelect = slot('SearchableModelSelect');
export const FileDropzone = slot('FileDropzone');

export const useAgentHandle: AdminKitHooks['useAgentHandle'] = (r, o) => useAdminKit().hooks.useAgentHandle(r, o);
export const useFocusTrap: AdminKitHooks['useFocusTrap'] = (r, o) => useAdminKit().hooks.useFocusTrap(r, o);
export function useDirtyGuard<T>(required: { current: T; original: T | null }, optional?: { translate?: Translate | undefined; host?: DirtyGuardHostPort | undefined }): DirtyGuard {
  return useAdminKit().hooks.useDirtyGuard<T>(required, optional);
}
export const useSettlementGeneration: AdminKitHooks['useSettlementGeneration'] = () => useAdminKit().hooks.useSettlementGeneration();
export const useConfirmController: AdminKitHooks['useConfirmController'] = (r, o) => useAdminKit().hooks.useConfirmController(r, o);
export const useNativeDialog: AdminKitHooks['useNativeDialog'] = (r, o) => useAdminKit().hooks.useNativeDialog(r, o);
/** The host's UI translator, returned as is. The empty objects keep the screen-facing required/optional shape. */
export function useT(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): KitTranslator {
  return useAdminKit().hooks.useT();
}

export const useTabBarKeyboard: AdminKitHooks['useTabBarKeyboard'] = (r, o) => useAdminKit().hooks.useTabBarKeyboard(r, o);
export function useSerialWrites(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): SerialWrites {
  return useAdminKit().hooks.useSerialWrites();
}
export function useCodeWrap(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): CodeWrapController {
  return useAdminKit().hooks.useCodeWrap();
}
export const useAgentPluginFileTree: AdminKitHooks['useAgentPluginFileTree'] = (r, o) => useAdminKit().hooks.useAgentPluginFileTree(r, o);
export const useInfoTip: AdminKitHooks['useInfoTip'] = (r, o) => useAdminKit().hooks.useInfoTip(r, o);
export const usePanelPosition: AdminKitHooks['usePanelPosition'] = (r, o) => useAdminKit().hooks.usePanelPosition(r, o);
export const useSelectDropdown: AdminKitHooks['useSelectDropdown'] = (r, o) => useAdminKit().hooks.useSelectDropdown(r, o);

/** The host's CHAT translator (the chat library's locale context), distinct from the UI `useT` above. */
export function useChatT(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): KitChatTranslator {
  return useAdminKit().chat.useT();
}

export const useFabPosition: AdminKitChat['useFabPosition'] = (r, o) => useAdminKit().chat.useFabPosition(r, o);
/** Builds a same-name facade of one chat component: it renders the kit's implementation, and the kit hook is an injectable prop like `slot`'s. */
type ChatComponentName = 'ConversationList' | 'ChatSettingsSegmented' | 'McpUiSurfaceCard';
function chatSlot<K extends ChatComponentName>(name: K): ComponentType<ComponentProps<AdminKitChat[K]> & { useAdminKitHook?: typeof useAdminKit }> {
  return function AdminKitChatSlot({ useAdminKitHook = useAdminKit, ...props }) {
    const Impl = useAdminKitHook().chat[name] as unknown as ComponentType<Record<string, unknown>>;
    return <Impl {...props} />;
  };
}
/* Same-name facades of the chat components: each renders the kit's real implementation, so moved admin code imports them from here, never from the chat library. */
export const ConversationList = chatSlot('ConversationList');
export const ChatSettingsSegmented = chatSlot('ChatSettingsSegmented');
export const McpUiSurfaceCard = chatSlot('McpUiSurfaceCard');
/** The attachment uploader factory, read once per render: the injected function, never copied. */
export function useAdminKitChatRunValues(_required: Record<string, never> = {}, _optional: Record<string, never> = {})
  : Pick<AdminKitChat, 'createDaemonAttachmentUploader'> {
  return useAdminKit().chat;
}
/** The chat library's plain values (selection resolver and notice copy), read once per render: the injected object, never copied. */
export function useAdminKitChatValues(_required: Record<string, never> = {}, _optional: Record<string, never> = {})
  : Pick<AdminKitChat, 'resolveChatPaneSelection' | 'SECRET_REDACTED_NOTICE' | 'CREDENTIAL_CARD_GUIDANCE' | 'conversationTitleForDisplay' | 'deriveConversationTitle'
    | 'mcpUiSurfaceSlotKey' | 'midRunUserMessageSlotKey' | 'MCP_UI_EXT_EVENT_NAME' | 'MID_RUN_USER_MESSAGE_EXT_EVENT_NAME'
    | 'isTerminalRunStatus' | 'createExtEventRendererRegistry' | 'createLastConversationStore' | 'createAssistantChatsClient' | 'createAgentInventorySnapshot'
    | 'createConditionalHistoryRead' | 'createChatAttachmentValidator' | 'createDaemonAttachmentUploader'> {
  return useAdminKit().chat;
}

export const useFetchQuery: FetchQueryAdapter['useFetchQuery'] = (r, o) => useAdminKit().query.useFetchQuery(r, o);
export const useFetchMutation: FetchQueryAdapter['useFetchMutation'] = (r, o) => useAdminKit().query.useFetchMutation(r, o);
export const useInvalidate: FetchQueryAdapter['useInvalidate'] = () => useAdminKit().query.useInvalidate();
export const useCachedLoader: FetchQueryAdapter['useCachedLoader'] = (r, o) => useAdminKit().query.useCachedLoader(r, o);
export const useFetchQueryScope: AdminQueryKit['useFetchQueryScope'] = (r, o) => useAdminKit().query.useFetchQueryScope(r, o);

export const useMediaProvidersTab: AdminMediaProvidersKit['useMediaProvidersTab'] = (options) => useAdminKit().mediaProviders.useMediaProvidersTab(options);
/** The pure media-provider rules, read once per render by the hook that calls them. */
export function useMediaProviderRules(): AdminMediaProvidersKit['rules'] { return useAdminKit().mediaProviders.rules; }
/** applyAdminTheme / resolveColorScheme / defaultAdminTheme, read once per render. */
export function useAdminThemeKit(): AdminThemeKit { return useAdminKit().theme; }
/** The injected plain values, read once per render. The same objects the host passed: never copied. */
export function useAdminKitValues(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): AdminKitValues { return useAdminKit().values; }

export type * from './kit-admin-surfaces.js';
export type { MediaProviderCatalogPolicy, MediaProviderOption };

/* ---------- kit validation ---------- */
export { validateAdminScreenKit, type AdminScreenKit } from '../core/screen-kit-requirements.js';

// Kept last: the capability manifest names this entry after its first verb export, which must stay `useAdminKit`.
export { assertAdminKit, validateAdminKit } from './kit-validation.js';
export type { AdminKitInput, AdminKitIssue } from './kit-validation.js';
