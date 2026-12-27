import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createRef, forwardRef, memo, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AdminKitProvider, AdminScreenKitProvider, useAdminKit, SearchableModelSelect, SeeMore, Button, Icon, InfoTip, TabBar, type AdminKitChat, type InfoTipProps, type KitIconName, useAdminKitValues, useAdminThemeKit, useChatT, useDirtyGuard, useFetchQuery, useMediaProviderRules, useT } from '../kit.js';
import {
  HtmlEditor, CodeWithLines, CodeWrapToggle, FileDropzone, I18nProvider, PreviewModalShell, RemixIcon, SettingsDialogShell, Toast,
  useAdminKitChatValues, useAdminKitChatRunValues, useAgentPluginFileTree, useCodeWrap, useFabPosition, useInfoTip, useSerialWrites, useTabBarKeyboard,
  ChatSettingsSegmented, ConversationList, McpUiSurfaceCard, type AdminKit, type AdminKitHooks, type AdminKitValues, type ChatPaneAgent, type FabPositionInput,
} from '../kit.js';
import { fakeAdminKit, fixtureQuery } from '../testing-kit.js';
import { renderWithAdminKit } from './render-with-admin-kit.js';
import { assertAdminKit, useAgentHandle, validateAdminKit, type AdminKitInput, type ButtonProps } from '../kit.js';
import { ConfirmDialog } from '../components/ConfirmDialog/ConfirmDialog.js';

it('uses screen-specific components and inherits the other slots from the global kit', () => {
  const kit = fakeAdminKit({ components: {
    Button: ({ children }) => <button data-binding="global">{children}</button>,
    Icon: () => <span>Inherited icon</span>,
  } });
  renderWithAdminKit(<>
    <Button>Outside</Button>
    <AdminScreenKitProvider components={{
      Button: ({ children }) => <button data-binding="screen">{children}</button>,
    }}>
      <Button>Inside</Button>
      <Icon name="play" />
    </AdminScreenKitProvider>
  </>, { kit });
  expect(screen.getByRole('button', { name: 'Outside' }).getAttribute('data-binding')).toBe('global');
  expect(screen.getByRole('button', { name: 'Inside' }).getAttribute('data-binding')).toBe('screen');
  expect(screen.getByText('Inherited icon').textContent).toBe('Inherited icon');
});

it('delegates agent handle resolution to the host with both argument objects', () => {
  const resolve = vi.fn<AdminKitHooks['useAgentHandle']>(() => 'host-owned-handle');
  const kit = fakeAdminKit({ hooks: { useAgentHandle: resolve } });
  const required = { agentHandle: 'requested-handle' };
  const optional = {};
  const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;
  const { result } = renderHook(() => useAgentHandle(required, optional), { wrapper });
  expect(result.current).toBe('host-owned-handle');
  expect(resolve.mock.calls).toEqual([[required, optional]]);
});

describe('admin kit contract', () => {
  it('validates the testing kit and accepts memo and forwardRef components', () => {
    expect(() => assertAdminKit(fakeAdminKit())).not.toThrow();
    const WrappedButton = memo(forwardRef<HTMLButtonElement, ButtonProps>(function WrappedButton({ children }, ref) {
      return <button ref={ref}>{children}</button>;
    }));
    const kit = fakeAdminKit({ components: { Button: WrappedButton } });
    const ref = createRef<HTMLButtonElement>();
    renderWithAdminKit(<Button ref={ref}>Wrapped button</Button>, { kit });
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Wrapped button' }));
  });

  it('mounts a kit without a visual HTML editor and explains the unavailable surface', () => {
    const base = fakeAdminKit();
    const { HtmlEditor: _editor, ...components } = base.components;
    const kit = { ...base, components } satisfies AdminKitInput;
    const translate = vi.fn(() => 'No visual editor');
    render(<AdminKitProvider kit={kit}><HtmlEditor html="<p>Draft</p>" onChange={vi.fn()} translate={translate} /></AdminKitProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('No visual editor');
    expect(translate.mock.calls).toEqual([['Visual HTML editing is unavailable.']]);
  });

  it('opens the real confirmation dialog with all three built-in hooks', async () => {
    const fullKit = fakeAdminKit();
    const { useConfirmController: _confirm, useNativeDialog: _native, useFocusTrap: _focus, ...hooks } = fullKit.hooks;
    const kit = { ...fullKit, hooks } satisfies AdminKitInput;
    const onCancel = vi.fn();
    let rejectConfirm!: (error: Error) => void;
    const firstConfirm = new Promise<void>((_resolve, reject) => { rejectConfirm = reject; });
    const onConfirm = vi.fn().mockReturnValueOnce(firstConfirm).mockResolvedValueOnce(undefined);
    render(<AdminKitProvider kit={kit}>
      <ConfirmDialog open title="Discard edits?" body="Unsaved edits will be lost." confirmLabel="Discard"
        agentHandle="discard" agentMayConfirm={false} onConfirm={onConfirm} onCancel={onCancel} />
    </AdminKitProvider>);

    expect(screen.getByRole('dialog', { name: 'Discard edits?' })).toHaveAttribute('open');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getByRole('button', { name: 'Discard' });
    expect(cancel).toHaveFocus();
    expect(cancel).toHaveAttribute('data-agent-element', 'discard-cancel');
    expect(confirm).not.toHaveAttribute('data-agent-element');
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();

    fireEvent.click(confirm);
    expect(cancel).toBeDisabled();
    expect(confirm).toBeDisabled();
    fireEvent.click(cancel);
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => { rejectConfirm(new Error('Save failed')); });
    expect(await screen.findByRole('alert')).toHaveTextContent('The action failed. Please try again.');
    await act(async () => { fireEvent.click(confirm); });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledExactlyOnceWith();
  });

  it('keeps a host dialog hook when filling the other defaults', () => {
    const fullKit = fakeAdminKit();
    const { useConfirmController: _confirm, useNativeDialog: _native, ...hooks } = fullKit.hooks;
    const useFocusTrap = vi.fn<AdminKitHooks['useFocusTrap']>();
    const kit = { ...fullKit, hooks: { ...hooks, useFocusTrap } } satisfies AdminKitInput;
    render(<AdminKitProvider kit={kit}>
      <ConfirmDialog open title="Discard edits?" body="" confirmLabel="Discard" onConfirm={vi.fn()} onCancel={vi.fn()} />
    </AdminKitProvider>);
    expect(useFocusTrap).toHaveBeenCalledWith({ containerRef: { current: screen.getByRole('dialog') } }, { active: true });
  });

  it('reports all invalid and missing bindings at mount before rendering children', () => {
    const fullKit = fakeAdminKit();
    const { useAdminLocale: _locale, ...hooks } = fullKit.hooks;
    const { useInvalidate: _invalidate, ...query } = fullKit.query;
    const { maskedKeyLabel: _mask, ...rules } = fullKit.mediaProviders.rules;
    const kit = {
      ...fullKit,
      components: { ...fullKit.components, Button: {} },
      hooks: { ...hooks, useFocusTrap: true },
      query,
      mediaProviders: { ...fullKit.mediaProviders, rules },
      values: { ...fullKit.values, SAVE_DEBOUNCE_MS: '600' },
    };
    const issues = [
      { path: 'components.Button', problem: 'invalid', expected: 'component' },
      { path: 'hooks.useAdminLocale', problem: 'missing', expected: 'function' },
      { path: 'hooks.useFocusTrap', problem: 'invalid', expected: 'function' },
      { path: 'query.useInvalidate', problem: 'missing', expected: 'function' },
      { path: 'mediaProviders.rules.maskedKeyLabel', problem: 'missing', expected: 'function' },
      { path: 'values.SAVE_DEBOUNCE_MS', problem: 'invalid', expected: 'number' },
    ];
    expect(validateAdminKit(kit)).toEqual(issues);
    const message = ['Invalid @jini-ai/admin AdminKit:', ...issues.map(issue => `- ${issue.path} (${issue.problem}, expected ${issue.expected})`)].join('\n');
    expect(() => assertAdminKit(kit)).toThrow(message);
    const Child = vi.fn(() => null);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => render(<AdminKitProvider kit={kit as unknown as AdminKitInput}><Child /></AdminKitProvider>)).toThrow(message);
      expect(Child).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('mounts with unused feature sections absent', () => {
    const { chat: _chat, mediaProviders: _mediaProviders, ...kit } = fakeAdminKit();
    expect(validateAdminKit(kit)).toEqual([]);
    render(<AdminKitProvider kit={kit}><Button>Save</Button></AdminKitProvider>);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('leaves host getters untouched until a screen reads a binding', () => {
    const fullKit = fakeAdminKit();
    const readMedia = vi.fn(() => fullKit.mediaProviders);
    const readValues = vi.fn(() => fullKit.values);
    const kit = {
      ...fullKit,
      get mediaProviders() { return readMedia(); },
      get values() { return readValues(); },
    } satisfies AdminKitInput;
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;

    expect(validateAdminKit(kit)).toEqual([]);
    render(<Button>Save</Button>, { wrapper });
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(readMedia).not.toHaveBeenCalled();
    expect(readValues).not.toHaveBeenCalled();
    expect(renderHook(() => useMediaProviderRules(), { wrapper }).result.current).toBe(fullKit.mediaProviders.rules);
    expect(renderHook(() => useAdminKitValues(), { wrapper }).result.current).toBe(fullKit.values);
    expect(readMedia).toHaveBeenCalledTimes(1);
    expect(readValues).toHaveBeenCalledTimes(1);
  });

  it('accepts explicitly omitted features and reports the exact member when a screen uses one', () => {
    const kit = { ...fakeAdminKit(), chat: false, mediaProviders: false } satisfies AdminKitInput;
    expect(validateAdminKit(kit)).toEqual([]);
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;
    render(<Button>Save</Button>, { wrapper });
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => renderHook(() => useChatT(), { wrapper })).toThrow('AdminKit member chat.useT requires the chat section. The host set chat: false.');
      expect(() => renderHook(() => useMediaProviderRules().maskedKeyLabel({ entry: undefined }), { wrapper }))
        .toThrow('AdminKit member mediaProviders.rules.maskedKeyLabel requires the mediaProviders section. The host set mediaProviders: false.');
    } finally {
      spy.mockRestore();
    }
  });

  it('throws a plain-words error when a facade renders outside a provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Button>x</Button>)).toThrow(/need <AdminKitProvider kit=/);
    spy.mockRestore();
  });

  it('keeps the first kit when the provider re-renders with another', () => {
    const second = vi.fn(() => <span>second</span>);
    const first = fakeAdminKit();
    const other = fakeAdminKit({ components: { Button: second } });
    const view = render(<AdminKitProvider kit={first}><Button>one</Button></AdminKitProvider>);
    view.rerender(<AdminKitProvider kit={other}><Button>one</Button></AdminKitProvider>);
    expect(second).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'one' })).toBeTruthy();
  });

  it('forwards props and the ref to the kit component', () => {
    const received = vi.fn();
    const kit = fakeAdminKit({ components: { Button: (p) => <button ref={p.ref} onClick={() => p.onPress?.({})}>{p.children}</button> } });
    const ref = createRef<HTMLButtonElement>();
    renderWithAdminKit(<Button ref={ref} onPress={received}>go</Button>, { kit });
    screen.getByRole('button', { name: 'go' }).click();
    expect(received).toHaveBeenCalledWith({});
    expect(ref.current).toBe(screen.getByRole('button', { name: 'go' }));
  });

  it('hook facades return the kit values', () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AdminKitProvider kit={fakeAdminKit({ query: fixtureQuery({ data: 'rows' }) })}>{children}</AdminKitProvider>
    );
    expect(renderHook(() => useDirtyGuard({ current: 1, original: 2 }), { wrapper }).result.current.isDirty).toBe(true);
    expect(renderHook(() => useFetchQuery({ key: ['a'], fetch: async () => 'x' }), { wrapper }).result.current.data).toBe('rows');
    expect(renderHook(() => useMediaProviderRules(), { wrapper }).result.current.maskedKeyLabel({ entry: undefined })).toBeNull();
    expect(renderHook(() => useAdminThemeKit(), { wrapper }).result.current.resolveColorScheme({ preference: 'dark' })).toBe('dark');
  });
});


it('uses an injected kit and forwards the original button ref without the hook prop', () => {
  const received = vi.fn();
  const kit = fakeAdminKit({ components: { Button: (props) => {
    received(props);
    return <button ref={props.ref}>{props.children}</button>;
  } } });
  const ref = createRef<HTMLButtonElement>();
  render(<Button ref={ref} useAdminKitHook={() => kit}>Injected button</Button>);
  expect(ref.current).toBe(screen.getByRole('button', { name: 'Injected button' }));
  expect(received.mock.calls[0]![0]).not.toHaveProperty('useAdminKitHook');
});

describe('admin kit: UI icon, UI translator and injected values (A-K2-0a)', () => {
  it('renders the injected Icon with the props the screen passes, through the provider', () => {
    const received = vi.fn();
    const kit = fakeAdminKit({ components: { Icon: (props) => {
      received(props);
      return <svg role="img" aria-label={props['aria-label']} data-icon={props.name} />;
    } } });
    renderWithAdminKit(<Icon name="play" size={18} aria-label="Video file" />, { kit });
    expect(screen.getByRole('img', { name: 'Video file' }).getAttribute('data-icon')).toBe('play');
    // The slot always hands the implementation a `ref` (null here); every screen prop arrives unchanged.
    expect(received).toHaveBeenCalledWith({ name: 'play', size: 18, 'aria-label': 'Video file', ref: null });
  });

  it('the useT facade returns the UI translator the host injected', () => {
    const uiTranslator = (key: string) => `ui-sentinel:${key}`;
    const kit = fakeAdminKit({ hooks: { useT: () => uiTranslator } });
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;
    const t = renderHook(() => useT(), { wrapper }).result.current;
    expect(t).toBe(uiTranslator);
    expect(t('Save')).toBe('ui-sentinel:Save');
  });

  it('routes the glyphs the migrating admin screens render through the injected Icon', () => {
    // Database, import-export, library, media and skills screens render these once they import the kit Icon.
    const names = [
      'timeline', 'migrate-forward', 'tray-export', 'tray-import', 'more-horizontal-outline', 'tray-upload', 'document-lines',
      'tiles-four', 'picture-frame', 'video-frame', 'cloud-outline', 'bin-lidded', 'document-marked',
    ] as const satisfies readonly KitIconName[];
    const kit = fakeAdminKit({ components: { Icon: (props) => <svg role="img" aria-label={props.name} data-icon={props.name} /> } });
    renderWithAdminKit(<>{names.map((name) => <Icon key={name} name={name} />)}</>, { kit });
    expect(screen.getAllByRole('img').map((el) => el.getAttribute('data-icon'))).toEqual([...names]);
  });

  it('the useT and values facades take empty required/optional objects and still return the injected objects', () => {
    const uiTranslator = (key: string, vars?: Readonly<Record<string, string | number>>) => `${key}:${vars?.n ?? ''}`;
    const kit = fakeAdminKit({ hooks: { useT: () => uiTranslator } });
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;
    const read = renderHook(() => ({ t: useT({}, {}), values: useAdminKitValues({}, {}), bare: useAdminKitValues() }), { wrapper }).result.current;
    expect(read.t).toBe(uiTranslator);
    expect(read.t('Count', { n: 2 })).toBe('Count:2');
    expect(read.values).toBe(kit.values);
    expect(read.bare).toBe(kit.values);
  });

  it('hands screens the exact injected values, not copies', () => {
    const values = {
      SETTINGS_DIALOG_DICTIONARIES: { en: { Save: 'Save' } },
      DEFAULT_NOTIFICATIONS_PREFERENCES: { soundEnabled: false, successSoundId: 'ding', failureSoundId: 'buzz', desktopEnabled: false },
      UNREACHABLE_RETRY_DELAYS_MS: [1_000, 2_000],
      LOCAL_BACKUP_PRINCIPAL_ID: 'local-tab-backup',
    };
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={fakeAdminKit({ values })}>{children}</AdminKitProvider>;
    const read = renderHook(() => useAdminKitValues(), { wrapper }).result.current;
    expect(read.SETTINGS_DIALOG_DICTIONARIES).toBe(values.SETTINGS_DIALOG_DICTIONARIES);
    expect(read.DEFAULT_NOTIFICATIONS_PREFERENCES).toBe(values.DEFAULT_NOTIFICATIONS_PREFERENCES);
    expect(read.UNREACHABLE_RETRY_DELAYS_MS).toBe(values.UNREACHABLE_RETRY_DELAYS_MS);
    expect(read.LOCAL_BACKUP_PRINCIPAL_ID).toBe('local-tab-backup');
  });
});

describe('admin kit: chat translator and run posters (A-K2-0b)', () => {
  it('keeps the UI and chat translators distinct: each facade returns its own injected sentinel', () => {
    const kit = fakeAdminKit({ hooks: { useT: () => (key: string) => `ui-sentinel:${key}` }, chat: { useT: () => (key: string) => `chat-sentinel:${key}` } });
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;
    expect(renderHook(() => useChatT(), { wrapper }).result.current('Stop')).toBe('chat-sentinel:Stop');
    expect(renderHook(() => useT(), { wrapper }).result.current('Stop')).toBe('ui-sentinel:Stop');
    expect(renderHook(() => useChatT({}, {}), { wrapper }).result.current('Send')).toBe('chat-sentinel:Send');
  });

  it('hands each poster factory both argument objects intact, and returns its poster unchanged', () => {
    const typed = Object.assign(async () => 'delivered' as const, { toolName: 'ask-choice' });
    const midRun = async () => 'delivered' as const;
    const a2ui = async () => ({ ok: true }) as const;
    const chat: Partial<AdminKitChat> = {
      createTypedAnswerPoster: vi.fn(() => typed),
      createMidRunMessagePoster: vi.fn(() => midRun),
      createA2uiActionPoster: vi.fn(() => a2ui),
    };
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={fakeAdminKit({ chat })}>{children}</AdminKitProvider>;
    const posters = renderHook(() => useAdminKit().chat, { wrapper }).result.current;
    const onSecretRedacted = () => {};
    const reportFailure = () => {};
    const typedRequired = { baseUrl: '', fetch: globalThis.fetch, toolName: 'ask-choice' };
    const typedOptional = { path: '/host/tool-calls', onSecretRedacted };
    expect(posters.createTypedAnswerPoster(typedRequired, typedOptional)).toBe(typed);
    expect(chat.createTypedAnswerPoster).toHaveBeenCalledWith(typedRequired, typedOptional);
    const midRequired = { baseUrl: '', fetch: globalThis.fetch };
    const midOptional = { onSecretRedacted };
    expect(posters.createMidRunMessagePoster(midRequired, midOptional)).toBe(midRun);
    expect(chat.createMidRunMessagePoster).toHaveBeenCalledWith(midRequired, midOptional);
    const a2uiRequired = { baseUrl: '', path: '/host/a2ui', fetch: globalThis.fetch, reportFailure };
    const a2uiOptional = { timeoutMs: 5 };
    expect(posters.createA2uiActionPoster(a2uiRequired, a2uiOptional)).toBe(a2ui);
    expect(chat.createA2uiActionPoster).toHaveBeenCalledWith(a2uiRequired, a2uiOptional);
    expect(vi.mocked(chat.createA2uiActionPoster!).mock.calls[0]![0]).toBe(a2uiRequired);
  });

  it('passes the TabBar tab disabled/dot/dotLabel fields through to the injected TabBar', () => {
    const seen: unknown[] = [];
    const kit = fakeAdminKit({ components: { TabBar: (props) => { seen.push(...props.tabs); return <div role="tablist" aria-label={props.ariaLabel} />; } } });
    const tabs = [{ id: 'a', label: 'A', dot: true, dotLabel: 'Unsaved changes' }, { id: 'b', label: 'B', disabled: true }];
    renderWithAdminKit(<TabBar tabs={tabs} activeId="a" onChange={() => {}} ariaLabel="Sections" />, { kit });
    expect(screen.getByRole('tablist', { name: 'Sections' })).toBeTruthy();
    expect(seen).toEqual(tabs);
  });
});

describe('admin kit: B5 additions (A-K2-0a remainder + A-K2-0.J)', () => {
  const wrap = (kit: AdminKit) => ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;

  it('renders each new UI component through the provider with the props the screen passes', () => {
    const seen: Record<string, unknown> = {};
    const record = (name: string) => (props: object) => { seen[name] = props; return <span data-testid={name}>{(props as { children?: ReactNode }).children}</span>; };
    const kit = fakeAdminKit({ components: {
      RemixIcon: record('RemixIcon'), Toast: record('Toast'), I18nProvider: record('I18nProvider'), SettingsDialogShell: record('SettingsDialogShell'),
      CodeWithLines: record('CodeWithLines'), CodeWrapToggle: record('CodeWrapToggle'), PreviewModalShell: record('PreviewModalShell'), FileDropzone: record('FileDropzone'),
    } });
    const onDismiss = () => {};
    const onToggle = () => {};
    const onClose = () => {};
    const onFiles = () => {};
    const t = (key: string) => key;
    const tabs = [{ id: 'general', label: 'General', panel: <p>panel</p> }];
    const views = [{ id: 'source', label: 'Source', custom: <p>code</p> }];
    const icons = { 'fullscreen-exit': () => <i /> };
    renderWithAdminKit(
      <I18nProvider initialLocale="en" fallbackLocale="en" syncDocumentAttributes={false}>
        <RemixIcon name="group-line" size={16} />
        <Toast message="Saved" role="status" tone="success" ttlMs={5000} onDismiss={onDismiss} />
        <SettingsDialogShell tabs={tabs} presentation="inline" fullscreenEnabled={false} />
        <CodeWithLines text={'a\nb'} wrap />
        <CodeWrapToggle wrap={false} onToggle={onToggle} t={t} agentHandleId="wrap-toggle" />
        <PreviewModalShell title="theme.html" views={views} onClose={onClose} icons={icons} />
        <FileDropzone accept=".pdf" prompt="Drop here" onFiles={onFiles} />
      </I18nProvider>, { kit });
    expect(screen.getByTestId('I18nProvider')).toBeTruthy();
    expect(seen.RemixIcon).toEqual({ name: 'group-line', size: 16, ref: null });
    expect(seen.Toast).toEqual({ message: 'Saved', role: 'status', tone: 'success', ttlMs: 5000, onDismiss, ref: null });
    expect(seen.SettingsDialogShell).toEqual({ tabs, presentation: 'inline', fullscreenEnabled: false, ref: null });
    expect(seen.CodeWithLines).toEqual({ text: 'a\nb', wrap: true, ref: null });
    expect(seen.CodeWrapToggle).toEqual({ wrap: false, onToggle, t, agentHandleId: 'wrap-toggle', ref: null });
    expect(seen.PreviewModalShell).toEqual({ title: 'theme.html', views, onClose, icons, ref: null });
    expect(seen.FileDropzone).toEqual({ accept: '.pdf', prompt: 'Drop here', onFiles, ref: null });
    expect((seen.I18nProvider as { initialLocale: string }).initialLocale).toBe('en');
  });

  it('each new UI hook facade returns the injected sentinel and passes both argument objects through', () => {
    const sentinels = {
      useTabBarKeyboard: { onKeyDown: () => {} }, useSerialWrites: { run: async <T,>({ task }: { task: () => Promise<T> }) => task() },
      useCodeWrap: { wrap: true, toggleWrap: () => {} },
    };
    const useFileTreeImpl = vi.fn(() => 'file-tree-sentinel' as unknown as ReturnType<AdminKitHooks['useAgentPluginFileTree']>);
    const useInfoTipImpl = vi.fn(() => 'info-tip-sentinel' as unknown as ReturnType<AdminKitHooks['useInfoTip']>);
    const usePanelPositionImpl = vi.fn(() => 'panel-sentinel' as unknown as ReturnType<AdminKitHooks['usePanelPosition']>);
    const useSelectDropdownImpl = vi.fn(() => 'dropdown-sentinel' as unknown as ReturnType<AdminKitHooks['useSelectDropdown']>);
    const useTabBarKeyboardImpl = vi.fn(() => sentinels.useTabBarKeyboard);
    const kit = fakeAdminKit({ hooks: {
      useTabBarKeyboard: useTabBarKeyboardImpl, useSerialWrites: () => sentinels.useSerialWrites, useCodeWrap: () => sentinels.useCodeWrap,
      useAgentPluginFileTree: useFileTreeImpl, useInfoTip: useInfoTipImpl, usePanelPosition: usePanelPositionImpl, useSelectDropdown: useSelectDropdownImpl,
    } });
    const tabBarArgs = { tabs: [{ id: 'a', label: 'A' }], activeId: 'a', onChange: () => {} };
    const fileTreeArgs = { files: [{ relativePath: 'a/b.md', sizeBytes: 0, content: null, omitted: null }], selectedPath: null, onOpen: () => {} };
    const panelArgs = { open: true, triggerRef: createRef<HTMLButtonElement>(), panelRef: createRef<HTMLDivElement>(),
      searchInputRef: createRef<HTMLInputElement>(), showSearch: false, onOutOfView: () => {} };
    const dropdownArgs = { value: 'b', onChange: () => {}, options: [{ value: 'b', label: 'B', group: 'Pages' }] };
    const read = renderHook(() => ({
      tabBar: useTabBarKeyboard(tabBarArgs, {}), serial: useSerialWrites(), codeWrap: useCodeWrap({}, {}),
      fileTree: useAgentPluginFileTree(fileTreeArgs, { locale: 'de' }), infoTip: useInfoTip({}, { placement: 'bottom' }), panel: useAdminKit().hooks.usePanelPosition(panelArgs, {}), dropdown: useAdminKit().hooks.useSelectDropdown(dropdownArgs, { disabled: true }),
    }), { wrapper: wrap(kit) }).result.current;
    expect(read.tabBar).toBe(sentinels.useTabBarKeyboard);
    expect(read.serial).toBe(sentinels.useSerialWrites);
    expect(read.codeWrap).toBe(sentinels.useCodeWrap);
    expect(read.fileTree).toBe('file-tree-sentinel');
    expect(read.infoTip).toBe('info-tip-sentinel');
    expect(read.panel).toBe('panel-sentinel');
    expect(read.dropdown).toBe('dropdown-sentinel');
    expect(useTabBarKeyboardImpl).toHaveBeenCalledWith(tabBarArgs, {});
    expect(useFileTreeImpl).toHaveBeenCalledWith(fileTreeArgs, { locale: 'de' });
    expect(useInfoTipImpl).toHaveBeenCalledWith({}, { placement: 'bottom' });
    expect(usePanelPositionImpl).toHaveBeenCalledWith(panelArgs, {});
    expect(useSelectDropdownImpl).toHaveBeenCalledWith(dropdownArgs, { disabled: true });
  });

  it('the injected tabbed-dialog and copy hooks return the injected controller and pass every argument through', () => {
    const tabbed = { activeTabId: 'a', setActiveTabId: () => {} };
    const copier = { copied: false, copy: async () => true };
    const useTabbedDialogImpl = vi.fn(() => tabbed);
    const useCopyToClipboardImpl = vi.fn(() => copier);
    const kit = fakeAdminKit({ hooks: { useTabbedDialog: useTabbedDialogImpl, useCopyToClipboard: useCopyToClipboardImpl } });
    const tabArgs = { tabs: [{ id: 'a', label: 'A', panel: null }], initialActiveTabId: 'a' };
    const clipboard = { copyText: async () => true };
    const read = renderHook(() => ({ tabbed: useAdminKit().hooks.useTabbedDialog(tabArgs, {}), copier: useAdminKit().hooks.useCopyToClipboard(clipboard, 25) }), { wrapper: wrap(kit) }).result.current;
    expect(read.tabbed).toBe(tabbed);
    expect(read.copier).toBe(copier);
    expect(useTabbedDialogImpl).toHaveBeenCalledWith(tabArgs, {});
    expect(useCopyToClipboardImpl).toHaveBeenCalledWith(clipboard, 25);
  });

  it('the values reader hands back the injected UI functions by identity', () => {
    const values: Partial<AdminKitValues> = {
      buildSandboxProxyDataUrl: () => 'data:sentinel', openLightboxDialog: () => {}, closeLightboxDialog: () => {},
      resolveTabBarTabIndex: () => 0, hasPermission: () => true, standingDraftRecoveryMessage: () => 'recover',
      createStandingDraftLocalBackup: () => ({ write: () => {}, read: () => null, clear: () => {} }),
      createFailureChannel: () => ({ publish: () => {}, subscribe: () => () => {}, getSnapshot: () => null, getGeneration: () => 0, reset: () => {} }),
      resolveInitialActiveTabId: () => 'a', findActiveTab: () => undefined,
    };
    const read = renderHook(() => useAdminKitValues(), { wrapper: wrap(fakeAdminKit({ values })) }).result.current;
    for (const name of Object.keys(values) as (keyof AdminKitValues)[]) expect(read[name]).toBe(values[name]);
  });

  it('the fake values behave like the host ones: failure channel drops stale publishes, the backup skips a null principal', () => {
    const values = renderHook(() => useAdminKitValues(), { wrapper: wrap(fakeAdminKit()) }).result.current;
    const channel = values.createFailureChannel({}, {});
    const stale = channel.getGeneration();
    channel.reset();
    channel.publish({ failure: { message: 'old' } as never, generation: stale });
    expect(channel.getSnapshot()).toBeNull();
    const backup = values.createStandingDraftLocalBackup({ keyPrefix: 'k.', getStorage: () => localStorage }, {});
    const draft = { bodyFormat: 'html' as const, bodyHtml: '<p>x</p>', title: 'T', slug: 't', baseVersion: 1 };
    backup.write({ entryId: 'e', draft, savedAt: 'now' }, { principalId: null });
    expect(backup.read({ entryId: 'e' })).toBeNull();
    backup.write({ entryId: 'e', draft, savedAt: 'now' });
    expect(backup.read({ entryId: 'e' })).toMatchObject({ title: 'T', savedAt: 'now' });
  });

  it('useFabPosition forwards its input to the injected chat hook; the chat values reader returns the injected chat group', () => {
    const fab = { style: { right: 1, bottom: 2 }, onPointerDown: () => {}, consumeDragFlag: () => true, isDragging: false };
    const useFabPositionImpl = vi.fn(() => fab);
    const resolveChatPaneSelection = vi.fn(() => ({ agentId: 'claude', model: 'm' }));
    const kit = fakeAdminKit({ chat: { useFabPosition: useFabPositionImpl, resolveChatPaneSelection, SECRET_REDACTED_NOTICE: 'redacted-sentinel', CREDENTIAL_CARD_GUIDANCE: 'guidance-sentinel' } });
    const input: FabPositionInput = { dockOpen: false, avoidBottomPx: 0, storageKey: 'fab', storage: localStorage, viewport: window,
      pointerEvents: document, edgeMargin: 20, sizePx: 56, dragThresholdPx: 5 };
    const read = renderHook(() => ({ fab: useFabPosition(input, {}), chat: useAdminKitChatValues() }), { wrapper: wrap(kit) }).result.current;
    expect(read.fab).toBe(fab);
    expect(useFabPositionImpl).toHaveBeenCalledWith(input, {});
    expect(read.chat).toBe(kit.chat);
    expect(read.chat.SECRET_REDACTED_NOTICE).toBe('redacted-sentinel');
    expect(read.chat.CREDENTIAL_CARD_GUIDANCE).toBe('guidance-sentinel');
    const agents: ChatPaneAgent[] = [{ id: 'claude', name: 'Claude' }];
    expect(read.chat.resolveChatPaneSelection({ agents, requested: { agentId: 'claude' } })).toEqual({ agentId: 'claude', model: 'm' });
    expect(resolveChatPaneSelection).toHaveBeenCalledWith({ agents, requested: { agentId: 'claude' } });
  });
});

it('passes the InfoTip placement, icon, trigger label and description id through to the injected InfoTip', () => {
  const seen: unknown[] = [];
  const kit = fakeAdminKit({ components: { InfoTip: (props) => { seen.push(props); return <span role="note">{props.label}</span>; } } });
  const icon = <svg data-testid="tip-icon" />;
  renderWithAdminKit(<InfoTip label="Runs locally" placement="bottom" icon={icon} triggerLabel="About runs" descriptionId="run-desc" />, { kit });
  expect(screen.getByRole('note').textContent).toBe('Runs locally');
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ label: 'Runs locally', placement: 'bottom', icon, triggerLabel: 'About runs', descriptionId: 'run-desc' });
});

describe('admin kit: settings-slice values, visible interval and chat title/slot values (A-K2-0 batch 2)', () => {
  it('hands screens the exact injected functions and constants, not copies', () => {
    const readableTextColor = vi.fn(() => 'x');
    const mergeSaveStates = vi.fn(() => ({ status: 'saved' as const }));
    const canAcceptRefresh = vi.fn(() => false);
    const startVisibleInterval = vi.fn(() => () => {});
    const values = { ...fakeAdminKit().values, readableTextColor, mergeSaveStates, canAcceptRefresh, startVisibleInterval, SAVE_DEBOUNCE_MS: 5 };
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={fakeAdminKit({ values })}>{children}</AdminKitProvider>;
    const got = renderHook(() => useAdminKitValues({}, {}), { wrapper }).result.current;
    expect(got.readableTextColor({ hex: 'fff' })).toBe('x');
    expect(readableTextColor).toHaveBeenCalledWith({ hex: 'fff' });
    expect(got.mergeSaveStates({ states: [] })).toEqual({ status: 'saved' });
    expect(got.canAcceptRefresh({ timerPending: false, hasUnsavedEdits: false, mounted: true, commitsUnchanged: true })).toBe(false);
    got.startVisibleInterval({ tick: () => {}, periodMs: 10 });
    expect(startVisibleInterval).toHaveBeenCalledOnce();
    expect(got.SAVE_DEBOUNCE_MS).toBe(5);
  });

  it('chat values facade returns the injected title, slot-key functions and ext-event names', () => {
    const deriveConversationTitle = vi.fn(() => 'derived');
    const chat = { ...fakeAdminKit().chat, deriveConversationTitle, MCP_UI_EXT_EVENT_NAME: 'mcp-x', MID_RUN_USER_MESSAGE_EXT_EVENT_NAME: 'mid-x' };
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={fakeAdminKit({ chat })}>{children}</AdminKitProvider>;
    const got = renderHook(() => useAdminKitChatValues({}, {}), { wrapper }).result.current;
    expect(got.deriveConversationTitle({ prompt: 'p' })).toBe('derived');
    expect(deriveConversationTitle).toHaveBeenCalledWith({ prompt: 'p' });
    expect(got.conversationTitleForDisplay({ title: null, titleSource: 'fallback', firstPrompt: 'first' })).toBe('first');
    expect(got.mcpUiSurfaceSlotKey({ data: { id: 'a' } })).toBe('a');
    expect(got.midRunUserMessageSlotKey({ data: {} })).toBeUndefined();
    expect([got.MCP_UI_EXT_EVENT_NAME, got.MID_RUN_USER_MESSAGE_EXT_EVENT_NAME]).toEqual(['mcp-x', 'mid-x']);
  });
});

describe('admin kit: execution, settings-slice and editor hooks and values (A-K2-0 batch 3)', () => {
  const wrap = (kit: AdminKit) => ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;

  it('each injected hook receives its arguments and returns its result unchanged', () => {
    const useSettingsSliceSpy = vi.fn(() => ({ value: 7, loadError: null, saveState: { status: 'idle' as const }, onChange: () => {}, refresh: async () => {} }));
    const useWiredCopySpy = vi.fn(() => ({ copied: true, copy: async () => true }));
    const useI18nSpy = vi.fn(() => ({ locale: 'fr', setLocale: () => {}, t: (key: string) => key }));
    const kit = fakeAdminKit({ hooks: { useSettingsSlice: useSettingsSliceSpy as unknown as AdminKitHooks['useSettingsSlice'], useWiredCopyToClipboard: useWiredCopySpy, useI18n: useI18nSpy } });
    const options = { load: async () => 1, save: async () => [], defaultValue: 1, refreshPort: { publish: () => {}, subscribe: () => () => {} } };
    expect(renderHook(() => useAdminKit().hooks.useSettingsSlice(options), { wrapper: wrap(kit) }).result.current.value).toBe(7);
    expect(useSettingsSliceSpy).toHaveBeenCalledWith(options);
    expect(renderHook(() => useAdminKit().hooks.useWiredCopyToClipboard(250), { wrapper: wrap(kit) }).result.current.copied).toBe(true);
    expect(useWiredCopySpy).toHaveBeenCalledWith(250);
    expect(renderHook(() => useAdminKit().hooks.useI18n(), { wrapper: wrap(kit) }).result.current.locale).toBe('fr');
  });

  it('the fake kit hooks behave like a quiet host: slice holds its default, preview echoes the source, i18n is English', () => {
    const wrapper = wrap(fakeAdminKit());
    const slice = renderHook(() => useAdminKit().hooks.useSettingsSlice({ load: async () => 'a', save: async () => [], defaultValue: 'a', refreshPort: { publish: () => {}, subscribe: () => () => {} } }), { wrapper });
    expect(slice.result.current.value).toBe('a');
    expect(renderHook(() => useAdminKit().hooks.useDebouncedHtmlPreview({ source: '<p>x</p>', render: async () => '' }), { wrapper }).result.current).toEqual({ document: '<p>x</p>', loading: false, error: null });
    expect(renderHook(() => useAdminKit().hooks.useI18n(), { wrapper }).result.current.locale).toBe('en');
    const draft = renderHook(() => useAdminKit().hooks.useStandingDraftAutosave({ port: {} as never, backup: {} as never, entryId: null, enabled: false }), { wrapper }).result.current;
    expect(draft.recoverableDraft).toBeNull();
    expect(renderHook(() => useAdminKit().hooks.useExecutionCredential({ byok: {} as never, onByokChange: () => {}, port: {} as never, effects: {} as never }), { wrapper }).result.current.canSaveKey).toBe(false);
  });

  it('the fake cursor pages load the first page for the initial filters and refetch when the filters change', async () => {
    const fetchPage = vi.fn(async ({ filters }: { filters: string }) => ({ items: [filters], nextCursor: null }));
    const view = renderHook(() => useAdminKit().hooks.useCursorPages({ key: ({ filters }) => ['k', filters], fetchPage, initialFilters: 'a' }), { wrapper: wrap(fakeAdminKit()) });
    await waitFor(() => expect(view.result.current.rows).toEqual(['a']));
    act(() => view.result.current.applyFilters('b'));
    await waitFor(() => expect(view.result.current.rows).toEqual(['b']));
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('the fake values behave like the host ones for config writers, preset lookup, response guard, accent and markdown', () => {
    const v = fakeAdminKit().values;
    const config = { mode: 'local-cli' as const, byok: { protocol: 'openai' as const, providerId: 'p1', apiKey: '', baseUrl: '', model: '' }, localCli: { agentId: null } };
    expect(v.nextConfigForAgentSelect({ config, agentId: 'a' }).localCli.agentId).toBe('a');
    expect(v.nextConfigForAgentModel({ config, agentId: 'a', model: 'm' }).localCli.modelByAgentId).toEqual({ a: 'm' });
    expect(v.nextConfigForAgentReasoning({ config, agentId: 'a', reasoning: 'high' }).localCli.reasoningByAgentId).toEqual({ a: 'high' });
    expect(v.resolveSelectedPreset({ presets: [], config: config.byok })).toBeNull();
    expect(v.requireExecutionResponseData({ response: { data: 5 }, callSite: 'x' })).toBe(5);
    expect(() => v.requireExecutionResponseData({ response: null, callSite: 'loadThing' })).toThrow(/loadThing/);
    expect(v.normalizeAccentColor({ value: 3 })).toBeNull();
    expect(v.resolveAccentColor({ value: 3 })).toBe('black');
    expect(v.renderMarkdownToSafeHtml('<b>&')).toBe('&lt;b&gt;&amp;');
    expect(v.sourceDisplayLabel({ source: { id: 'i', fields: { url: 'u' } }, fieldSpecs: [{ key: 'url', label: 'U', kind: 'url' }] })).toBe('u');
    expect(v.isEditorSourceError({ error: new Error('x') })).toBe(false);
    expect(v.resolveSelectTriggerLabel({ selectedOption: null, placeholder: 'pick' }).text).toBe('pick');
  });

  it('the fake retry makes one attempt and the fake folder-drop maps files through the host port', async () => {
    const v = fakeAdminKit().values;
    const load = vi.fn(async () => 'ok');
    await expect(v.retryWhileUnreachable({ load, signal: new AbortController().signal, isUnreachable: () => true })).resolves.toBe('ok');
    expect(load).toHaveBeenCalledOnce();
    const file = new File(['x'], 'a.txt');
    expect(v.folderPathsFromDataTransfer({ dataTransfer: { files: [file] } as unknown as DataTransfer, port: { getPathForFile: () => '/p' } })).toEqual(['/p']);
  });
});

describe('admin kit: chat factories (A-K2-0 batch 3)', () => {
  const chat = () => fakeAdminKit().chat;

  it('chat values facade returns the injected factories by identity', () => {
    const createLastConversationStore = vi.fn(() => ({ read: () => 'c1', write: () => {}, clear: () => {} }));
    const kit = fakeAdminKit({ chat: { createLastConversationStore } });
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;
    const got = renderHook(() => useAdminKitChatValues({}, {}), { wrapper }).result.current;
    expect(got.createLastConversationStore({ scope: 's' }, { storage: null }).read()).toBe('c1');
    expect(createLastConversationStore).toHaveBeenCalledWith({ scope: 's' }, { storage: null });
  });

  it('the fake run-status and last-conversation helpers behave like the library ones', () => {
    expect(['queued', 'running', 'succeeded', 'failed', 'canceled', undefined].map((status) => chat().isTerminalRunStatus({ status: status as never })))
      .toEqual([false, false, true, true, true, false]);
    const store = chat().createLastConversationStore({ scope: 's' });
    store.write('c9');
    expect(store.read()).toBe('c9');
    store.clear();
    expect(store.read()).toBeNull();
  });

  it('the fake renderer registry registers, slots, reports terminal notices and unregisters', () => {
    const registry = chat().createExtEventRendererRegistry();
    const renderer = () => null;
    const off = registry.register({ name: 'x', renderer }, { slotKey: ({ data }) => String(data), terminalNotice: ({ events }) => events.length > 0 });
    expect(registry.get({ name: 'x' })).toBe(renderer);
    expect(registry.slot({ name: 'x', data: 7 })).toBe('x:7');
    expect(registry.hasTerminalNotice({ name: 'x', events: [1] })).toBe(true);
    off();
    expect(registry.get({ name: 'x' })).toBeUndefined();
    registry.register({ name: 'y', renderer });
    registry.clear();
    expect(registry.get({ name: 'y' })).toBeUndefined();
  });

  it('the fake history read unwraps messages and the fake validator keeps every attachment', async () => {
    const read = vi.fn(async () => ({ messages: [{ id: 'm', role: 'user' as const, content: 'hi' }] }));
    await expect(chat().createConditionalHistoryRead({ read })({ conversationId: 'c' })).resolves.toHaveLength(1);
    expect(read).toHaveBeenCalledWith({ conversationId: 'c' }, {});
    const attachments = [{ path: '/a', name: 'a', kind: 'file' as const }];
    await expect(chat().createChatAttachmentValidator({ fetch, endpoint: () => '', isSupportedRef: () => true, maxProbedAttachments: 1 })(attachments)).resolves.toBe(attachments);
    const client = chat().createAssistantChatsClient({ ports: { statusOf: () => 500, sleep: async () => {}, reportPermanent: () => {}, requestRunPrefixes: [] } });
    expect(client.resolveRememberedConversation({ remembered: 'a', conversations: [], listFailed: false })).toBe('forget');
    expect(chat().createAgentInventorySnapshot({ storage: sessionStorage, key: 'k' }).read({})).toBeUndefined();
  });
});

describe('admin kit: plugin admin-surface values and provider-setting rule', () => {
  it('hands screens the exact injected protocol functions, not copies', () => {
    const adminSurfaceFrameAttributes = vi.fn(() => ({ src: 's', title: 't', sandbox: 'allow-scripts', referrerPolicy: 'no-referrer' as const }));
    const isProviderSettingRequired = vi.fn(() => true);
    const values = { ...fakeAdminKit().values, adminSurfaceFrameAttributes, isProviderSettingRequired };
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={fakeAdminKit({ values })}>{children}</AdminKitProvider>;
    const got = renderHook(() => useAdminKitValues({}, {}), { wrapper }).result.current;
    expect(got.adminSurfaceFrameAttributes({ src: 's', title: 't' }).sandbox).toBe('allow-scripts');
    expect(adminSurfaceFrameAttributes).toHaveBeenCalledWith({ src: 's', title: 't' });
    expect(got.isProviderSettingRequired({ field: { required: true }, values: {} })).toBe(true);
    expect(got.createAdminSurfaceMount({ surfaceId: 'a' }).mountId).toBe('fake-mount-a');
  });
  it('passes a custom tip controller through the InfoTip slot', () => {
    const useTip = () => { throw new Error('unused'); };
    const seen: InfoTipProps[] = [];
    const kit = fakeAdminKit({ components: { InfoTip: (props) => { seen.push(props); return null; } } });
    renderWithAdminKit(<InfoTip label="x" useTip={useTip} />, { kit });
    expect(seen[0]?.useTip).toBe(useTip);
  });
});

describe('admin kit: chat components and run values (x8)', () => {
  const noop = () => {};
  it('renders the surviving facades and injected chat components with props intact', () => {
    const seen: unknown[] = [];
    const chat: Partial<AdminKitChat> = {
      ChatPane: (props) => { seen.push(props); return <div data-testid="inj-pane">{props.title}</div>; },
      ChatSettingsDialog: ({ open }) => <div data-testid="inj-dialog">{String(open)}</div>,
      JiniChatProvider: ({ children }) => <section data-testid="inj-provider">{children}</section>,
      ConversationList: ({ conversations, triggerLabel }) => <div data-testid="inj-list">{conversations.length}:{triggerLabel}</div>,
      ChatSettingsSegmented: ({ name }) => <div data-testid="inj-seg">{name}</div>,
      McpUiSurfaceCard: ({ name }) => <div data-testid="inj-mcp">{name}</div>,
      A2uiSurfaceCard: ({ name }) => <div data-testid="inj-a2ui">{name}</div>,
    };
    const transport = { startRun: async () => ({ runId: 'r' }), reattachRun: async () => {}, fetchRunStatus: async () => null, stopRun: async () => {} };
    const cardProps = { name: 'card', events: [], runStreaming: false, runSucceeded: false, runId: undefined };
    const kit = fakeAdminKit({ chat });
    const { ChatPane, ChatSettingsDialog, JiniChatProvider, A2uiSurfaceCard } = kit.chat;
    renderWithAdminKit(<JiniChatProvider transport={transport}>
      <ChatPane transport={transport} title="Assistant" />
      <ChatSettingsDialog open onClose={noop} displaySections={[]} permissions={{ enabled: true, canEdit: true, capabilities: [], onChange: noop }} />
      <ConversationList conversations={[{ id: 'c1', title: null }]} activeConversationId="c1" onSelect={noop} onCreate={noop} triggerLabel="Chats" />
      <ChatSettingsSegmented name="tools" items={[]} />
      <McpUiSurfaceCard {...cardProps} sandboxProxyUrl={new URL('https://proxy.test/')} />
      <A2uiSurfaceCard {...cardProps} clock={{ nowMs: () => 0 }} />
    </JiniChatProvider>, { kit });
    expect(screen.getByTestId('inj-pane').textContent).toBe('Assistant');
    expect(screen.getByTestId('inj-dialog').textContent).toBe('true');
    expect(screen.getByTestId('inj-list').textContent).toBe('1:Chats');
    expect(screen.getByTestId('inj-seg').textContent).toBe('tools');
    expect(screen.getByTestId('inj-mcp').textContent).toBe('card');
    expect(screen.getByTestId('inj-a2ui').textContent).toBe('card');
    expect((seen[0] as { transport: unknown }).transport).toBe(transport);
  });
  it('hands the uploader factory out as the injected function, uncopied', () => {
    const upload = async () => [];
    const chat: Partial<AdminKitChat> = { createDaemonAttachmentUploader: vi.fn(() => upload) };
    const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={fakeAdminKit({ chat })}>{children}</AdminKitProvider>;
    const values = renderHook(() => useAdminKitChatRunValues(), { wrapper }).result.current;
    const required = { baseUrl: '', fetch: globalThis.fetch };
    expect(values.createDaemonAttachmentUploader(required, { concurrency: 1 })).toBe(upload);
    expect(chat.createDaemonAttachmentUploader).toHaveBeenCalledWith(required, { concurrency: 1 });
  });
});

describe('admin kit: settings slots (SeeMore, SearchableModelSelect)', () => {
  it('renders SeeMore and SearchableModelSelect through the injected host components with the screen props', () => {
    const seen: Record<string, unknown> = {};
    const kit = fakeAdminKit({ components: {
      SeeMore: (props) => { seen.SeeMore = props; return <span data-testid="see-more">{props.children}</span>; },
      SearchableModelSelect: (props) => { seen.Model = props; return <span data-testid="model-select">{props.value}</span>; },
    } });
    const onChange = () => {};
    renderWithAdminKit(<><SeeMore lines={1} moreLabel="More">body</SeeMore>
      <SearchableModelSelect models={[{ id: 'm1', label: 'M1' }]} value="m1" onChange={onChange} ariaLabel="Model" searchPlaceholder="Search" /></>, { kit });
    expect(screen.getByTestId('see-more').textContent).toBe('body');
    expect(screen.getByTestId('model-select').textContent).toBe('m1');
    expect(seen.SeeMore).toMatchObject({ lines: 1, moreLabel: 'More' });
    expect(seen.Model).toMatchObject({ ariaLabel: 'Model', searchPlaceholder: 'Search', onChange });
  });
});
