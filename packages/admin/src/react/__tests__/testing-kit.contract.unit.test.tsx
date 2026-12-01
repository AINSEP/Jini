import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { expect, it, vi } from 'vitest';
import type { ByokConfig } from '../kit.js';
import { fakeAdminKit, fixtureQuery } from '../testing-kit.js';

const byok: ByokConfig = { protocol: 'openai', providerId: null, apiKey: '', baseUrl: 'https://api.example.test', model: 'example' };

it('panel positioning retains an explicit host position until the caller clears it', () => {
  const { hooks } = fakeAdminKit();
  const onOutOfView = vi.fn();
  const { result } = renderHook(() => hooks.usePanelPosition({ open: true, showSearch: false, onOutOfView,
    triggerRef: createRef<HTMLButtonElement>(), panelRef: createRef<HTMLDivElement>(), searchInputRef: createRef<HTMLInputElement>() }));
  expect(result.current.position).toBeNull();
  act(() => result.current.setPosition({ top: 12, left: 25, width: 240, maxHeight: 180 }));
  act(() => result.current.updatePosition());
  expect(result.current.position).toEqual({ top: 12, left: 25, width: 240, maxHeight: 180 });
  expect(onOutOfView.mock.calls).toEqual([]);
  act(() => result.current.setPosition(null));
  expect(result.current.position).toBeNull();
});

it('the mouse-only select fixture leaves keyboard selection to a host hook and gives each option a distinct ID', async () => {
  const { hooks } = fakeAdminKit();
  const onChange = vi.fn();
  function Select() {
    const select = hooks.useSelectDropdown({ value: 'first', options: [{ value: 'first', label: 'First' }], onChange });
    return <><button onClick={select.openPanel} onKeyDown={select.handleTriggerKeyDown}>Open options</button>
      {select.open ? <div onKeyDown={select.handlePanelKeyDown}><input aria-label="Options" />
        <span id={select.optionId(0)}>First option</span><span id={select.optionId(2)}>Third option</span></div> : null}</>;
  }
  render(<Select />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Open options' }));
  await user.keyboard('{ArrowDown}');
  await user.click(screen.getByRole('textbox', { name: 'Options' }));
  await user.keyboard('{Enter}');
  expect(screen.getByText('First option').id).toBe('fake-listbox-option-0');
  expect(screen.getByText('Third option').id).toBe('fake-listbox-option-2');
  expect(onChange.mock.calls).toEqual([]);
});

it('the execution credential fixture never loads, saves or migrates a real credential', async () => {
  const unexpected = vi.fn((): never => { throw new Error('credential I/O is forbidden in this fixture'); });
  const refreshPort = { publish: unexpected, subscribe: unexpected };
  const effects = { namespace: 'execution', refreshPort, readLegacyCredential: unexpected, clearLegacyCredential: unexpected,
    describeError: unexpected, hasTypedKey: unexpected, storedKeyIsForOtherEndpoint: unexpected, hasUsableKey: unexpected,
    storedKeyBlocksProbe: unexpected, credentialHint: unexpected };
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => hooks.useExecutionCredential({ byok, onByokChange: unexpected,
    port: { loadAdminExecutionCredential: unexpected, saveAdminExecutionCredential: unexpected }, effects }));
  await act(async () => {
    await result.current.saveKey(); await result.current.saveSettings(); await result.current.migrateLegacyKey();
    result.current.dismissLegacyPrompt();
  });
  expect(result.current).toMatchObject({ stored: null, legacyKey: null, canSaveKey: false, canDiscoverModels: false,
    saveState: { status: 'idle' }, settingsSaveState: { status: 'idle' }, apiKeyStoredExternally: false });
  expect(unexpected.mock.calls).toEqual([]);
});

it('settings refresh preserves a locally changed value without loading or saving', async () => {
  const unexpected = vi.fn((): never => { throw new Error('settings I/O is forbidden'); });
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => hooks.useSettingsSlice({ defaultValue: 'original', load: unexpected, save: unexpected,
    refreshPort: { publish: unexpected, subscribe: unexpected } }));
  act(() => result.current.onChange('edited'));
  await act(async () => { await result.current.refresh(); });
  expect(result.current.value).toBe('edited');
  expect(result.current.saveState).toEqual({ status: 'idle' });
  expect(result.current.loadError).toBeNull();
  expect(unexpected.mock.calls).toEqual([]);
});

it('the autosave fixture reports no discarded draft and never writes either persistence port', async () => {
  const unexpected = vi.fn((): never => { throw new Error('draft I/O is forbidden'); });
  const { hooks } = fakeAdminKit();
  const draft = { bodyFormat: 'html' as const, bodyHtml: '<p>Edited</p>', title: 'Draft', slug: 'draft', baseVersion: 7 };
  const { result } = renderHook(() => hooks.useStandingDraftAutosave({ entryId: 'page', enabled: true,
    port: { putAutosave: unexpected, getAutosave: unexpected, discardAutosave: unexpected },
    backup: { write: unexpected, read: unexpected, clear: unexpected } }));
  act(() => { result.current.scheduleAutosave(draft); result.current.supersedeBasis(8);
    result.current.preserveFailedSave({ error: new Error('refused'), draft }); result.current.dismissRecoverable(); });
  await expect(result.current.clearStandingDraft()).resolves.toEqual({ discarded: false });
  expect(result.current.recoverableDraft).toBeNull();
  expect(result.current.staleBasis).toBeNull();
  expect(unexpected.mock.calls).toEqual([]);
});

it('cursor fixture loadMore preserves the first page without issuing another request', async () => {
  const fetchPage = vi.fn(async () => ({ items: ['alpha', 'beta'], nextCursor: 'page-2' }));
  const { result } = renderHook(() => fakeAdminKit().hooks.useCursorPages({
    key: ({ filters }) => ['rows', filters], fetchPage, initialFilters: 'published',
  }));
  await act(async () => {});
  expect(result.current.rows).toEqual(['alpha', 'beta']);
  expect(result.current.nextCursor).toBe('page-2');
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.rows).toEqual(['alpha', 'beta']);
  expect(result.current.loadingMore).toBe(false);
  expect(fetchPage.mock.calls).toEqual([[{ filters: 'published' }]]);
});

it('the fixture locale remains English after a requested locale change', () => {
  const { hooks } = fakeAdminKit();
  const { result, rerender } = renderHook(() => hooks.useI18n());
  act(() => result.current.setLocale('fr'));
  rerender();
  expect(result.current.locale).toBe('en');
  expect(result.current.t('Hello {name}', { name: 'Ada' })).toBe('Hello Ada');
});

it('fixture query refresh, invalidation and replacement never invoke a fetch or retain a cache value', async () => {
  const query = fixtureQuery({ data: 'seed' });
  const fetch = vi.fn(async () => 'network');
  const read = query.useFetchQuery({ key: ['row'], fetch });
  read.refetch();
  query.useInvalidate()({ key: ['row'] });
  const loader = query.useCachedLoader<string>({ key: ['row'] });
  loader.replace({ value: 'replacement' });
  expect(loader.peek()).toBeUndefined();
  await expect(loader.load()).resolves.toBe('seed');
  expect(read).toMatchObject({ data: 'seed', status: 'success', isFetching: false, error: null });
  expect(query.useFetchQueryScope({ owner: {} })).toBe(1);
  expect(fetch.mock.calls).toEqual([]);
  const run = vi.fn(async ({ input }: { input: { value: string } }) => `saved:${input.value}`);
  const mutation = query.useFetchMutation({ run });
  await expect(mutation.mutate({ input: { value: 'edit' } })).resolves.toBe('saved:edit');
  mutation.reset();
  expect(mutation.status).toBe('idle');
  expect(mutation.error).toBeNull();
  expect(run.mock.calls).toEqual([[{ input: { value: 'edit' } }]]);
});

it('the fake theme application and its disposer preserve host styles', () => {
  const { theme } = fakeAdminKit();
  const target = document.createElement('div');
  target.style.setProperty('--host-marker', 'preserved');
  const before = target.getAttribute('style');
  const dispose = theme.applyAdminTheme({ theme: theme.defaultAdminTheme }, { target, document });
  expect(target.getAttribute('style')).toBe(before);
  dispose();
  expect(target.getAttribute('style')).toBe(before);
});

it('fake permission and tab values distinguish allowed actions and the active tab', () => {
  const { values } = fakeAdminKit();
  const tabs = [{ id: 'first', label: 'First' }, { id: 'second', label: 'Second' }];
  expect(values.resolveTabBarTabIndex({ tabs, activeId: 'second', tab: tabs[0]! })).toBe(-1);
  expect(values.resolveTabBarTabIndex({ tabs, activeId: 'second', tab: tabs[1]! })).toBe(0);
  expect(values.hasPermission({ permissions: ['read', 'write'], permission: 'write' })).toBe(true);
  expect(values.hasPermission({ permissions: ['read'], permission: 'write' })).toBe(false);
  expect(values.buildSandboxProxyDataUrl({ hostOrigin: 'https://admin.example.test' })).toBe('data:text/html,fake-sandbox-proxy');
  expect(values.standingDraftRecoveryMessage({ draft: { bodyFormat: 'html', title: 'Draft', slug: 'draft', baseVersion: 1,
    savedAt: '2026-11-30T12:34:00Z', savedByPrincipalId: 'operator' }, t: key => `translated:${key}` }))
    .toBe('translated:Unsaved draft from 2026-11-30T12:34:00Z');
});

it('fake contrast and refresh rules pin the length boundary and each refresh veto independently', () => {
  const { values } = fakeAdminKit();
  expect(values.readableTextColor({ hex: '#fff' })).toBe('white');
  expect(values.readableTextColor({ hex: '#ffff' })).toBe('black');
  const ready = { timerPending: false, hasUnsavedEdits: false, mounted: true, commitsUnchanged: true };
  expect(values.canAcceptRefresh(ready)).toBe(true);
  expect(values.canAcceptRefresh({ ...ready, timerPending: true })).toBe(false);
  expect(values.canAcceptRefresh({ ...ready, hasUnsavedEdits: true })).toBe(false);
  expect(values.canAcceptRefresh({ ...ready, mounted: false })).toBe(false);
  expect(values.canAcceptRefresh({ ...ready, commitsUnchanged: false })).toBe(false);
});

it('visible intervals tick at the requested period and stop permanently on disposal', () => {
  vi.useFakeTimers();
  try {
    const tick = vi.fn();
    const stop = fakeAdminKit().values.startVisibleInterval({ tick, periodMs: 37 });
    vi.advanceTimersByTime(36);
    expect(tick.mock.calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(tick.mock.calls).toEqual([[]]);
    vi.advanceTimersByTime(37);
    expect(tick.mock.calls).toEqual([[], []]);
    stop();
    vi.advanceTimersByTime(370);
    expect(tick.mock.calls).toEqual([[], []]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('the fake execution connection test and clipboard refuse success without touching host ports', async () => {
  const unexpected = vi.fn((): never => { throw new Error('host I/O is forbidden'); });
  const { values } = fakeAdminKit();
  const adapter = values.createExecutionHttpAdapter({ transport: { detectExecutionAgents: unexpected,
    testExecutionConnection: unexpected, testExecutionAgent: unexpected, listExecutionModels: unexpected } });
  await expect(adapter.createPort().testConnection(byok)).resolves.toEqual({ ok: false, message: 'fake-kit' });
  await expect(values.createBrowserViewerClipboard().copyText('private text')).resolves.toBe(false);
  expect(values.findEditorBlockOpening({ html: '<p id="target">Body</p>', target: { tagName: 'p', occurrenceIndex: 0, id: 'target' } })).toBeUndefined();
  expect(unexpected.mock.calls).toEqual([]);
});

it('the fake admin-surface boundary refuses links, resize and action messages without opening anything', async () => {
  const { values } = fakeAdminKit();
  const openLink = vi.fn();
  const mount = { mountId: 'mount', frame: {}, descriptor: { actions: [] } };
  const event = { origin: 'null', source: mount.frame, data: { kind: 'open-link', url: 'https://example.test' } };
  await expect(values.openAdminSurfaceLink({ event, mount, openLink })).resolves.toEqual({ ok: false, ignored: 'fake' });
  expect(values.readAdminSurfaceResize({ event, mount })).toBeNull();
  expect(values.validateAdminSurfaceMessage({ event, mount })).toEqual({ ok: false, ignored: 'fake' });
  expect(openLink.mock.calls).toEqual([]);
  expect(values.isProviderSettingRequired({ field: { required: true }, values: {} })).toBe(true);
  expect(values.isProviderSettingRequired({ field: { required: false }, values: {} })).toBe(false);
});

it('fake chat posters preserve tool identity and return offline outcomes without calling fetch', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const reportFailure = vi.fn();
  const { chat } = fakeAdminKit();
  const typed = chat.createTypedAnswerPoster({ baseUrl: 'https://admin.example.test', fetch, toolName: 'ask_operator' });
  expect(typed.toolName).toBe('ask_operator');
  await expect(typed({ text: 'answer' })).resolves.toBe('not-pending');
  await expect(chat.createMidRunMessagePoster({ baseUrl: '', fetch })({ runId: 'run', text: 'continue' })).resolves.toBe('not-running');
  await expect(chat.createA2uiActionPoster({ baseUrl: '', path: '/action', fetch, reportFailure })('run', { action: 'submit' }))
    .resolves.toEqual({ ok: false, reason: 'fake-kit' });
  const { result } = renderHook(() => chat.useT());
  expect(result.current('Question {name}', { name: 'Ada' })).toBe('Question {name}');
  expect(chat.deriveConversationTitle({ prompt: '1234567890'.repeat(5) })).toBe('1234567890'.repeat(4));
  expect(chat.deriveConversationTitle({ prompt: 'Short title' })).toBe('Short title');
  const upload = chat.createDaemonAttachmentUploader({ baseUrl: '', fetch });
  await expect(upload([new File(['bytes'], 'note.txt')])).resolves.toEqual([]);
  expect(fetch.mock.calls).toEqual([]);
  expect(reportFailure.mock.calls).toEqual([]);
});

it('fake chat surface components render their markers and the provider preserves children', () => {
  const unexpected = vi.fn((): never => { throw new Error('chat transport must not run'); });
  const transport = { startRun: unexpected, reattachRun: unexpected, fetchRunStatus: unexpected, stopRun: unexpected };
  const { ChatPane, ChatSettingsDialog, JiniChatProvider, McpUiSurfaceCard, A2uiSurfaceCard } = fakeAdminKit().chat;
  const permissions = { enabled: false, canEdit: false, capabilities: [], onChange: unexpected };
  const surface = { name: 'surface', events: [], runStreaming: false, runSucceeded: false, runId: undefined };
  const view = render(<JiniChatProvider transport={transport}><p>Host child</p><ChatPane transport={transport} />
    <ChatSettingsDialog open onClose={unexpected} displaySections={[]} permissions={permissions} />
    <McpUiSurfaceCard {...surface} sandboxProxyUrl={new URL('https://admin.example.test/proxy')} />
    <A2uiSurfaceCard {...surface} clock={{ nowMs: () => 0 }} /></JiniChatProvider>);
  expect(screen.getByText('Host child')).toBeVisible();
  expect(screen.getByTestId('fake-chat-pane')).toBeVisible();
  expect(screen.getByRole('dialog')).toBe(screen.getByTestId('fake-chat-settings-dialog'));
  expect(screen.getByTestId('fake-mcp-ui-card')).toBeVisible();
  expect(screen.getByTestId('fake-a2ui-card')).toBeVisible();
  view.rerender(<ChatSettingsDialog open={false} onClose={unexpected} displaySections={[]} permissions={permissions} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(unexpected.mock.calls).toEqual([]);
});

it('the fake FAB keeps its fixed position without dragging or persisting host state', async () => {
  const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
  const { chat } = fakeAdminKit();
  const { result } = renderHook(() => chat.useFabPosition({ dockOpen: false, avoidBottomPx: 60, storageKey: 'fab', storage,
    viewport: window, pointerEvents: document, edgeMargin: 10, sizePx: 40, dragThresholdPx: 4 }));
  render(<button style={result.current.style} onPointerDown={result.current.onPointerDown}>Open assistant</button>);
  const button = screen.getByRole('button', { name: 'Open assistant' });
  await userEvent.setup().click(button);
  expect(button.style.right).toBe('20px');
  expect(button.style.bottom).toBe('20px');
  expect(result.current.isDragging).toBe(false);
  expect(result.current.consumeDragFlag()).toBe(false);
  expect(storage.getItem.mock.calls).toEqual([]);
  expect(storage.setItem.mock.calls).toEqual([]);
});

it('the fake save client returns terminal fixture outcomes without saving or reporting through host ports', async () => {
  const unexpected = vi.fn((): never => { throw new Error('conversation I/O must not run'); });
  const { chat } = fakeAdminKit();
  const client = chat.createAssistantChatsClient({ ports: {
    statusOf: unexpected, sleep: unexpected, reportPermanent: unexpected, requestRunPrefixes: ['request:'],
  } });
  const port = { listConversations: unexpected, createConversation: unexpected, renameConversation: unexpected,
    deleteConversation: unexpected, loadMessages: unexpected, saveMessage: unexpected };
  const input = { conversationId: 'conversation', message: { id: 'message', role: 'user' as const, content: 'Hello' },
    attempt: 2, isDisposed: () => false };
  expect(client.giveUpOutcome({ error: new Error('offline') })).toBe('permanent');
  await expect(client.handleSaveFailure({ ...input, error: new Error('offline') })).resolves.toEqual({ done: true, outcome: 'permanent' });
  await expect(client.attemptSave({ ...input, port })).resolves.toEqual({ done: true, outcome: 'saved' });
  expect(client.summarizeFlushOutcomes({ results: [{ message: input.message, outcome: 'saved' }], isConversationStillActive: true }))
    .toEqual({ idsToRelease: [], shouldRefresh: false });
  const { result } = renderHook(() => client.useAssistantChats({ port }));
  expect(result.current).toMatchObject({ conversations: [], activeId: null, paneKey: 'fake-pane', initialMessages: [] });
  await expect(result.current.ensureConversationId({})).resolves.toBeNull();
  await result.current.persistUserTurn({ conversationId: 'conversation', message: input.message });
  expect(unexpected.mock.calls).toEqual([]);
});

it('the fake inventory snapshot never reads or writes browser storage and deliberately retains no agents', () => {
  const storage = { getItem: vi.fn(() => 'existing host data'), setItem: vi.fn() };
  const snapshot = fakeAdminKit().chat.createAgentInventorySnapshot({ storage, key: 'agents' });
  snapshot.write({ agents: [{ id: 'agent', name: 'Example agent' }] });
  expect(snapshot.read({})).toBeUndefined();
  expect(storage.getItem.mock.calls).toEqual([]);
  expect(storage.setItem.mock.calls).toEqual([]);
});
