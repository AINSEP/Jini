import { isNonArrayRecord } from '@jini-ai/core/records';
import type { AdminKit, AdminKitHooks, AdminThemeColors, KitDictionaries } from './kit.js';
import { defaultAdminKitHooks } from './kit-dialog-defaults.js';

const omittableSections = ['chat', 'mediaProviders'] as const;
type OmittableSection = typeof omittableSections[number];
type DefaultedHook = keyof typeof defaultAdminKitHooks;

export type AdminKitInput = Omit<AdminKit, 'hooks' | OmittableSection> & {
  readonly hooks: Omit<AdminKitHooks, DefaultedHook> & Partial<Pick<AdminKitHooks, DefaultedHook>>;
} & { readonly [K in OmittableSection]?: AdminKit[K] | false | undefined };

type Kind = 'function' | 'component' | 'string' | 'number' | 'boolean' | 'number[]' | 'string[]' | 'dictionaries';
type Member = Kind | { readonly members: Members } | { readonly optional: Member };
type Members = Readonly<Record<string, Member>>;

type KitMember<T> = T extends (...args: never[]) => unknown ? 'function' | 'component'
  : T extends new (...args: never[]) => unknown ? 'component'
  : T extends string ? 'string'
  : T extends number ? 'number'
  : T extends boolean ? 'boolean'
  : T extends readonly number[] ? 'number[]'
  : T extends readonly string[] ? 'string[]'
  : T extends object ? string extends keyof T ? 'dictionaries' : { members: KitMembers<T> }
  : never;

// The mapped type requires a check for every property, including inherited contract members.
type KitMembers<T> = {
  [K in keyof T]-?: {} extends Pick<T, K> ? { optional: KitMember<Exclude<T[K], undefined>> } : KitMember<T[K]>;
};

const themeColors = {
  primary: 'string', primaryInk: 'string', bg: 'string', surface: 'string', text: 'string',
  muted: 'string', border: 'string', danger: 'string', success: 'string', warning: 'string',
} satisfies KitMembers<AdminThemeColors>;

const kitMembers = {
  fileTree: { optional: { members: { FileTree: 'component' } } },
  codeHighlighter: { optional: { members: { highlight: 'function' } } },
  components: { members: {
    Button: 'component', IconButton: 'component', TextField: 'component', TextArea: 'component',
    Select: 'component', Switch: 'component', Dialog: 'component', ConfirmDialog: 'component', Tabs: 'component',
    Menu: 'component', Notice: 'component', Spinner: 'component', Badge: 'component', InfoTip: 'component',
    Lightbox: 'component', WidgetSelect: 'component', TabBar: 'component', HtmlEditor: { optional: 'component' },
    ErrorNotice: 'component', Icon: 'component', RemixIcon: 'component', Toast: 'component',
    I18nProvider: 'component', SettingsDialogShell: 'component', CodeWithLines: 'component', CodeWrapToggle: 'component',
    PreviewModalShell: 'component', SecretInput: 'component', SeeMore: 'component', SearchableModelSelect: 'component',
    FileDropzone: 'component', LoadFailureNotice: { optional: 'component' },
  } },
  hooks: { members: {
    useAdminLocale: 'function', useAgentHandle: 'function', useFocusTrap: 'function', useDirtyGuard: 'function',
    useSettlementGeneration: 'function', useConfirmController: 'function', useNativeDialog: 'function', useT: 'function',
    useTabBarKeyboard: 'function', useSerialWrites: 'function', useCodeWrap: 'function', useAgentPluginFileTree: 'function',
    useInfoTip: 'function', usePanelPosition: 'function', useSelectDropdown: 'function', useTabbedDialog: 'function',
    useCopyToClipboard: 'function', useExecutionCredential: 'function', useSettingsSlice: 'function',
    useStandingDraftAutosave: 'function', useWiredCopyToClipboard: 'function', useCursorPages: 'function',
    useI18n: 'function', useDebouncedHtmlPreview: 'function',
  } },
  query: { members: {
    useFetchQuery: 'function', useFetchMutation: 'function', useInvalidate: 'function', useCachedLoader: 'function', useFetchQueryScope: 'function',
  } },
  mediaProviders: { members: {
    useMediaProvidersTab: 'function',
    rules: { members: {
      sortProvidersByConfigured: 'function', isEntryPresent: 'function', isMarkerOnlyEntry: 'function',
      maskedKeyLabel: 'function', isProviderBaseUrlInvalid: 'function', invalidBaseUrlProviderIds: 'function',
    } },
  } },
  theme: { members: {
    applyAdminTheme: 'function', resolveColorScheme: 'function',
    defaultAdminTheme: { members: {
      name: 'string',
      fonts: { members: { body: 'string', heading: 'string', mono: { optional: 'string' }, load: { optional: 'string[]' } } },
      light: { members: themeColors }, dark: { members: themeColors },
      radius: { optional: 'string' }, density: { optional: 'number' },
    } },
  } },
  values: { members: {
    isProviderSettingRequired: 'function', SETTINGS_DIALOG_DICTIONARIES: 'dictionaries',
    DEFAULT_NOTIFICATIONS_PREFERENCES: { members: {
      soundEnabled: 'boolean', successSoundId: 'string', failureSoundId: 'string', desktopEnabled: 'boolean',
    } },
    UNREACHABLE_RETRY_DELAYS_MS: 'number[]', LOCAL_BACKUP_PRINCIPAL_ID: 'string', buildSandboxProxyDataUrl: 'function',
    openLightboxDialog: 'function', closeLightboxDialog: 'function', resolveTabBarTabIndex: 'function', hasPermission: 'function',
    standingDraftRecoveryMessage: 'function', createStandingDraftLocalBackup: 'function', createFailureChannel: 'function',
    resolveInitialActiveTabId: 'function', findActiveTab: 'function', readableTextColor: 'function', canAcceptRefresh: 'function',
    mergeSaveStates: 'function', SAVE_DEBOUNCE_MS: 'number', startVisibleInterval: 'function', nextConfigForAgentSelect: 'function',
    nextConfigForAgentModel: 'function', nextConfigForAgentReasoning: 'function', resolveSelectedPreset: 'function',
    createExecutionHttpAdapter: 'function', requireExecutionResponseData: 'function', retryWhileUnreachable: 'function',
    createBrowserViewerClipboard: 'function', folderPathsFromDataTransfer: 'function', findEditorBlockOpening: 'function',
    isEditorSourceError: 'function', resolveAccentColor: 'function', normalizeAccentColor: 'function', resolveSelectTriggerLabel: 'function',
    infoTipBubbleStyle: 'function', renderMarkdownToSafeHtml: 'function', sourceDisplayLabel: 'function',
    adminSurfaceFrameAttributes: 'function', readAdminSurfaceTheme: 'function', adminSurfaceThemeMessage: 'function',
    adminSurfaceInitMessage: 'function', adminSurfaceActionResponse: 'function', createAdminSurfaceMount: 'function',
    openAdminSurfaceLink: 'function', readAdminSurfaceResize: 'function', validateAdminSurfaceMessage: 'function',
  } },
  chat: { members: {
    useT: 'function', createMidRunMessagePoster: 'function', createTypedAnswerPoster: 'function', createA2uiActionPoster: 'function',
    useFabPosition: 'function', resolveChatPaneSelection: 'function', conversationTitleForDisplay: 'function', deriveConversationTitle: 'function',
    mcpUiSurfaceSlotKey: 'function', midRunUserMessageSlotKey: 'function', MCP_UI_EXT_EVENT_NAME: 'string',
    MID_RUN_USER_MESSAGE_EXT_EVENT_NAME: 'string', SECRET_REDACTED_NOTICE: 'string', CREDENTIAL_CARD_GUIDANCE: 'string',
    isTerminalRunStatus: 'function', createExtEventRendererRegistry: 'function', createLastConversationStore: 'function',
    createAssistantChatsClient: 'function', createAgentInventorySnapshot: 'function', createConditionalHistoryRead: 'function',
    createChatAttachmentValidator: 'function', ChatPane: 'component', ChatSettingsDialog: 'component', JiniChatProvider: 'component',
    ChatDockHeader: { optional: 'component' }, ConversationList: 'component', ChatSettingsSegmented: 'component',
    McpUiSurfaceCard: 'component', A2uiSurfaceCard: 'component', createDaemonAttachmentUploader: 'function',
  } },
  sidebarCustomization: { optional: { members: {
    SortableGroups: 'component', SortableGroup: 'component', SortableItem: 'component',
    emptySortableOrder: 'function', parseSortableOrder: 'function', mergeSortableOrder: 'function',
    applySortableCommand: 'function', useSerialWrites: 'function',
  } } },
} satisfies KitMembers<AdminKit>;

export interface AdminKitIssue {
  readonly path: string;
  readonly problem: 'missing' | 'invalid';
  readonly expected: Kind | 'object';
}

const componentTags: ReadonlySet<unknown> = new Set([Symbol.for('react.forward_ref'), Symbol.for('react.memo'), Symbol.for('react.lazy')]);

function isDictionaries(value: unknown): value is KitDictionaries {
  const input = { value };
  return isNonArrayRecord(input) && Object.values(input.value).every(dictionary => {
    const entry = { value: dictionary };
    return dictionary === undefined || (isNonArrayRecord(entry) && Object.values(entry.value).every(text => typeof text === 'string'));
  });
}

function matchesKind(value: unknown, kind: Kind): boolean {
  switch (kind) {
    case 'component': {
      const input = { value };
      return typeof value === 'function' || (isNonArrayRecord(input) && componentTags.has(input.value.$$typeof));
    }
    case 'number[]': return Array.isArray(value) && value.every(entry => typeof entry === 'number');
    case 'string[]': return Array.isArray(value) && value.every(entry => typeof entry === 'string');
    case 'dictionaries': return isDictionaries(value);
    default: return typeof value === kind;
  }
}

function inspectMember(value: unknown, member: Member, path: string, issues: AdminKitIssue[]): void {
  if (typeof member === 'string') {
    if (!matchesKind(value, member)) issues.push({ path, problem: value === undefined ? 'missing' : 'invalid', expected: member });
    return;
  }
  if ('optional' in member) {
    if (value !== undefined) inspectMember(value, member.optional, path, issues);
    return;
  }
  inspectMembers(value, member.members, path, issues);
}

function hasGetter(value: object, name: string): boolean {
  for (let owner: object | null = value; owner !== null; owner = Object.getPrototypeOf(owner) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    if (descriptor) return descriptor.get !== undefined;
  }
  return false;
}

function isOmitted(value: unknown): value is false | undefined {
  return value === false || value === undefined;
}

function isOmittedSection(path: string, name: string, value: unknown): boolean {
  return path === '' && isOmitted(value) && omittableSections.some(section => section === name);
}

function inspectMembers(value: unknown, members: Members, path: string, issues: AdminKitIssue[]): void {
  const input = { value };
  if (!isNonArrayRecord(input)) {
    issues.push({ path: path || 'kit', problem: value === undefined ? 'missing' : 'invalid', expected: 'object' });
    return;
  }
  for (const [name, child] of Object.entries(members)) {
    // Some hosts defer bindings until the screen that needs them reads the getter.
    if (hasGetter(input.value, name)) continue;
    const childValue = input.value[name];
    const childPath = path ? `${path}.${name}` : name;
    if (!isOmittedSection(path, name, childValue)) {
      inspectMember(childValue, child, childPath, issues);
    }
  }
}

function withOverrides(source: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
  // Preserve host-supplied inherited and non-enumerable slots, even if the input is frozen.
  return Object.create(Object.getPrototypeOf(source), {
    ...Object.getOwnPropertyDescriptors(source),
    ...Object.getOwnPropertyDescriptors(overrides),
  }) as Record<string, unknown>;
}

function inspectAdminKit(input: unknown) {
  const original = { value: input };
  let kit = input;
  if (isNonArrayRecord(original) && !hasGetter(original.value, 'hooks')) {
    const hooks = { value: original.value.hooks };
    if (isNonArrayRecord(hooks)) {
      const defaults = Object.entries(defaultAdminKitHooks).filter(([name]) => !(name in hooks.value));
      if (defaults.length > 0) {
        kit = withOverrides(original.value, { hooks: withOverrides(hooks.value, Object.fromEntries(defaults)) });
      }
    }
  }
  const issues: AdminKitIssue[] = [];
  inspectMembers(kit, kitMembers, '', issues);
  return { kit, issues };
}

/** Returns every missing or invalid binding without mounting React or invoking host hooks. */
export function validateAdminKit(input: unknown): readonly AdminKitIssue[] {
  return inspectAdminKit(input).issues;
}

function throwForIssues(issues: readonly AdminKitIssue[]): void {
  if (issues.length === 0) return;
  const details = issues.map(({ path, problem, expected }) => `- ${path} (${problem}, expected ${expected})`).join('\n');
  throw new Error(`Invalid @jini-ai/admin AdminKit:\n${details}`);
}

/** Checks a host kit against the same contract as AdminKitProvider. */
export function assertAdminKit(input: unknown): asserts input is AdminKitInput {
  throwForIssues(validateAdminKit(input));
}

function omittedSection(section: OmittableSection, members: Members, path: string, reason: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, member] of Object.entries(members)) {
    const memberPath = `${path}.${name}`;
    const shape = typeof member === 'object' && 'optional' in member ? member.optional : member;
    if (typeof shape === 'object' && 'members' in shape) {
      Object.defineProperty(result, name, { enumerable: true, value: omittedSection(section, shape.members, memberPath, reason) });
    } else {
      Object.defineProperty(result, name, { enumerable: true, get() {
        throw new Error(`AdminKit member ${memberPath} requires the ${section} section. ${reason}`);
      } });
    }
  }
  return result;
}

export function resolveAdminKit(input: AdminKitInput): AdminKit {
  const { kit, issues } = inspectAdminKit(input);
  throwForIssues(issues);
  const checked = kit as Record<string, unknown>;
  const overrides: Record<string, unknown> = {};
  for (const section of omittableSections) {
    if (hasGetter(checked, section)) continue;
    const binding = checked[section];
    if (isOmitted(binding)) {
      const reason = binding === false ? `The host set ${section}: false.` : 'The host did not supply this section.';
      overrides[section] = omittedSection(section, kitMembers[section].members, section, reason);
    }
  }
  // Validation covers the complete kit shape. Each omitted section now throws on member access.
  return (Object.keys(overrides).length ? withOverrides(checked, overrides) : checked) as unknown as AdminKit;
}

/** Validate screen overrides before applying them to the inherited component slots. */
export function scopeAdminKit(kit: AdminKit, components: Partial<AdminKit['components']>): AdminKit {
  const issues: AdminKitIssue[] = [];
  for (const [name, value] of Object.entries(components)) {
    const member = Object.hasOwn(kitMembers.components.members, name)
      ? (kitMembers.components.members as Members)[name] : undefined;
    if (member) inspectMember(value, member, `components.${name}`, issues);
    else issues.push({ path: `components.${name}`, problem: 'invalid', expected: 'component' });
  }
  throwForIssues(issues);
  const scoped = withOverrides(kit.components as unknown as Record<string, unknown>, components);
  return withOverrides(kit as unknown as Record<string, unknown>, { components: scoped }) as unknown as AdminKit;
}

function inspectScreenSection({ value, section, names, issues }: {
  value: unknown; section: string; names: readonly string[]; issues: AdminKitIssue[];
}): void {
  const schema = (kitMembers as Members)[section];
  // Screen declarations name immediate members of a kit section.
  if (typeof schema !== 'object' || !('members' in schema)) throw new Error(`Unknown kit section ${section}`);
  const binding = { value };
  const provided = isNonArrayRecord(binding) ? binding.value : undefined;
  for (const name of names) {
    const member = schema.members[name];
    // A new declaration must have a matching validation rule.
    if (!member) throw new Error(`Unknown kit member ${section}.${name}`);
    inspectMember(provided?.[name], member, `${section}.${name}`, issues);
  }
}

/** Validate only the declared bindings and list missing leaves even when a section is absent. */
export function validateScreenKit(input: unknown, requirements: Readonly<Record<string, readonly string[]>>): readonly AdminKitIssue[] {
  const root = { value: input };
  const kit = isNonArrayRecord(root) ? root.value : undefined;
  const issues: AdminKitIssue[] = [];
  for (const [section, names] of Object.entries(requirements)) {
    inspectScreenSection({ value: kit?.[section], section, names, issues });
  }
  return issues;
}
