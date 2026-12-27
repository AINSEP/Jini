import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { expect, it, vi } from "vitest";
import type { UserFacingError } from "@jini-ai/core";
import type { AdminKitHooks } from "../kit.js";
import { fakeAdminKit, fixtureQuery } from "../testing-kit.js";

it("preserves the lightweight fixture's field, select, switch and menu input contracts", async () => {
  const kit = fakeAdminKit();
  const { TextField, TextArea, Select, Switch, Menu, IconButton } = kit.components;
  const user = userEvent.setup();
  const changeText = vi.fn();
  const changeNotes = vi.fn();
  const changeMode = vi.fn();
  const toggle = vi.fn();
  const run = vi.fn();
  const disabled = vi.fn();
  const ref = createRef<HTMLButtonElement>();
  render(<>
    <TextField label="Name" value="" type="text" onValueChange={changeText} />
    <TextArea label="Notes" value="" onValueChange={changeNotes} />
    <Select label="Mode" value="read" options={[{ value: "read", label: "Read" }, { value: "write", label: "Write" }, { value: "owner", label: "Owner", disabled: true }]} onValueChange={changeMode} />
    <Switch label="Notify" checked={false} onCheckedChange={toggle} />
    <Menu label="Actions" items={[{ id: "edit", label: "Edit", onPress: run }, { id: "locked", label: "Locked", disabled: true, onPress: disabled }]} />
    <IconButton label="Save icon" ref={ref} pending onPress={disabled}>+</IconButton>
  </>);
  await user.type(screen.getByRole("textbox", { name: "Name" }), "J");
  await user.type(screen.getByRole("textbox", { name: "Notes" }), "R");
  await user.selectOptions(screen.getByRole("combobox", { name: "Mode" }), "write");
  await user.selectOptions(screen.getByRole("combobox", { name: "Mode" }), "owner");
  await user.click(screen.getByRole("switch", { name: "Notify" }));
  const menu = within(screen.getByRole("menu", { name: "Actions" }));
  await user.click(menu.getByRole("menuitem", { name: "Edit" }));
  await user.click(menu.getByRole("menuitem", { name: "Locked" }));
  const icon = screen.getByRole("button", { name: "Save icon" });
  expect(ref.current).toBe(icon);
  expect(icon).toBeDisabled();
  await user.click(icon);
  expect([changeText.mock.calls, changeNotes.mock.calls, changeMode.mock.calls, toggle.mock.calls, run.mock.calls]).toEqual([
    [[{ value: "J" }]], [[{ value: "R" }]], [[{ value: "write" }]], [[{ checked: true }]], [[{}]],
  ]);
  expect(disabled.mock.calls).toEqual([]);
});

it("keeps local shell selection until the host controls it and reports requested tab IDs", async () => {
  const user = userEvent.setup();
  const { SettingsDialogShell } = fakeAdminKit().components;
  const onActiveTabIdChange = vi.fn();
  const tabs = [
    { id: "general", label: "General", panel: "General configuration" },
    { id: "identity", label: "Identity", panel: "Identity configuration" },
  ];
  const view = render(<SettingsDialogShell tabs={tabs} initialActiveTabId="identity" onActiveTabIdChange={onActiveTabIdChange} />);
  expect(screen.getByRole("tabpanel")).toHaveTextContent("Identity configuration");
  await user.click(screen.getByRole("tab", { name: "General" }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent("General configuration");
  view.rerender(<SettingsDialogShell tabs={tabs} activeTabId="identity" onActiveTabIdChange={onActiveTabIdChange} />);
  await user.click(screen.getByRole("tab", { name: "General" }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent("Identity configuration");
  expect(onActiveTabIdChange.mock.calls).toEqual([["general"], ["general"]]);
});

it("keeps fake select filtering, disabled opening and callback delivery in sync", () => {
  const kit = fakeAdminKit();
  const onChange = vi.fn();
  const amber = { value: "amber", label: "Amber" };
  const blue = { value: "blue", label: "Bright Blue" };
  const props = { value: "amber", onChange, options: [amber, blue] };
  const { result, rerender } = renderHook(({ disabled }) => kit.hooks.useSelectDropdown(props, { disabled }), { initialProps: { disabled: true } });
  act(() => result.current.openPanel());
  expect(result.current.open).toBe(false);
  expect(result.current.selectedOption).toEqual(amber);
  rerender({ disabled: false });
  act(() => { result.current.openPanel(); result.current.setQuery("BLUE"); });
  expect(result.current.open).toBe(true);
  expect(result.current.filtered).toEqual([blue]);
  act(() => result.current.selectOption(blue));
  expect(result.current.open).toBe(false);
  expect(onChange.mock.calls).toEqual([["blue"]]);
});

it("reports the clipboard adapter's latest result without using the real clipboard", async () => {
  const { hooks } = fakeAdminKit();
  const copyText = vi.fn<Parameters<AdminKitHooks["useCopyToClipboard"]>[0]["copyText"]>()
    .mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const { result } = renderHook(() => hooks.useCopyToClipboard({ copyText }));
  expect(result.current.copied).toBe(false);
  await act(async () => { expect(await result.current.copy("copied-details")).toBe(true); });
  expect(result.current.copied).toBe(true);
  await act(async () => { expect(await result.current.copy("denied-details")).toBe(false); });
  expect(result.current.copied).toBe(false);
  expect(copyText.mock.calls).toEqual([["copied-details"], ["denied-details"]]);
});

it("clears failure notices and never delivers a stale publish or notifies an unsubscribed listener", () => {
  const onPublish = vi.fn();
  const channel = fakeAdminKit().values.createFailureChannel({}, { onPublish });
  const failure: UserFacingError = { message: "Could not save", step: "save", action: "Try again", cause: "", copyText: "Could not save" };
  const notice = vi.fn(() => channel.getSnapshot());
  const unsubscribe = channel.subscribe(notice);
  const previous = channel.getGeneration();
  channel.publish({ failure, generation: previous });
  expect(channel.getSnapshot()).toEqual(failure);
  channel.reset();
  expect(channel.getSnapshot()).toBeNull();
  channel.publish({ failure, generation: previous });
  expect(channel.getSnapshot()).toBeNull();
  expect(notice.mock.results.map(item => item.value)).toEqual([failure, null]);
  unsubscribe();
  channel.publish({ failure });
  expect(onPublish.mock.calls).toEqual([[{ failure }], [{ failure }]]);
  expect(notice).toHaveBeenCalledTimes(2);
});

it("selects only available chat agents and leaves no requested model behind when none is available", () => {
  const { resolveChatPaneSelection } = fakeAdminKit().chat;
  const agents = [{ id: "down", name: "Down", available: false }, { id: "up", name: "Up" }, { id: "another", name: "Another" }];
  expect(resolveChatPaneSelection({ agents, requested: { agentId: "another", model: "chosen" } })).toEqual({ agentId: "another", model: "chosen" });
  expect(resolveChatPaneSelection({ agents, requested: { agentId: "down" } })).toEqual({ agentId: "up" });
  expect(resolveChatPaneSelection({ agents: [agents[0]!], requested: { agentId: "down", model: "unavailable" } })).toEqual({ agentId: "" });
});

it("delivers selected file objects and renders the preview content and close affordance", async () => {
  const { FileDropzone, PreviewModalShell } = fakeAdminKit().components;
  const onFiles = vi.fn();
  const onClose = vi.fn();
  const user = userEvent.setup();
  const file = new File(["document bytes"], "example.txt", { type: "text/plain" });
  render(<>
    <FileDropzone onFiles={onFiles} accept="text/plain" />
    <PreviewModalShell title="Draft preview" headerExtras={<p>Revision 9</p>}
      views={[{ id: "source", label: "Source", custom: <p>Draft body</p> }]} onClose={onClose} />
  </>);
  await user.upload(screen.getByLabelText("Drop files"), file);
  expect(onFiles.mock.calls).toEqual([[[file]]]);
  const modal = within(screen.getByRole("dialog", { name: "Draft preview" }));
  expect(modal.getByText("Revision 9")).toBeVisible();
  expect(modal.getByRole("region", { name: "Source" })).toHaveTextContent("Draft body");
  await user.click(modal.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
});

it("keeps each fake hook's wrap choice and tip visibility independent", async () => {
  const { components, hooks } = fakeAdminKit();
  const { CodeWrapToggle, CodeWithLines, Button } = components;
  function CodePreview() {
    const { wrap, toggleWrap } = hooks.useCodeWrap();
    const tip = hooks.useInfoTip();
    return <>
      <CodeWrapToggle wrap={wrap} onToggle={toggleWrap} t={key => key} agentHandleId="wrap-code" />
      <CodeWithLines text="model: intent" wrap={wrap} />
      <Button onPress={tip.toggle}>Toggle help</Button>
      <Button onPress={tip.hide}>Hide help</Button>
      {tip.open ? <p role="status">Large lines can wrap.</p> : null}
    </>;
  }
  const user = userEvent.setup();
  render(<CodePreview />);
  const wrapButton = screen.getByRole("button", { name: "Wrap lines" });
  const code = screen.getByText("model: intent");
  expect(code).toHaveAttribute("data-wrap", "false");
  await user.click(wrapButton);
  expect(wrapButton).toHaveAttribute("aria-pressed", "true");
  expect(code).toHaveAttribute("data-wrap", "true");
  await user.click(screen.getByRole("button", { name: "Toggle help" }));
  expect(screen.getByRole("status")).toHaveTextContent("Large lines can wrap.");
  await user.click(screen.getByRole("button", { name: "Hide help" }));
  expect(screen.queryByRole("status")).toBeNull();
  expect(code).toHaveAttribute("data-wrap", "true");
  await user.click(wrapButton);
  expect(wrapButton).toHaveAttribute("aria-pressed", "false");
});

it("uses supplied reads before fixture data and gives a save failure precedence over other slices", async () => {
  const adapter = fixtureQuery({ data: "initial fixture" });
  const fetch = vi.fn(async () => "actual supplied read");
  const fromPort = adapter.useCachedLoader({ key: ["actual"], fetch });
  const fromFixture = adapter.useCachedLoader({ key: ["fixture"] });
  await expect(fromPort.load()).resolves.toBe("actual supplied read");
  await expect(fromFixture.load()).resolves.toBe("initial fixture");
  expect(fetch.mock.calls).toEqual([[]]);

  const { mergeSaveStates, resolveInitialActiveTabId } = fakeAdminKit().values;
  const failed = { status: "error", message: "Transport refused" } as const;
  expect(mergeSaveStates({ states: [{ status: "saved" }, { status: "saving" }, failed] })).toEqual(failed);
  expect(mergeSaveStates({ states: [{ status: "idle" }, { status: "saved" }] })).toEqual({ status: "saved" });
  expect(mergeSaveStates({ states: [] })).toEqual({ status: "idle" });
  const tabs = [{ id: "first", label: "First", panel: null }, { id: "second", label: "Second", panel: null }];
  expect(resolveInitialActiveTabId({ tabs }, { initialTabId: "second" })).toBe("second");
  expect(resolveInitialActiveTabId({ tabs }, { initialTabId: "removed" })).toBe("first");
  expect(resolveInitialActiveTabId({ tabs: [] })).toBeNull();
});

it("the fixture confirmation separates cancel and confirm and hides a closed dialog", async () => {
  const { ConfirmDialog } = fakeAdminKit().components;
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  const props = { open: true, title: 'Discard draft?', body: 'The saved version stays.', confirmLabel: 'Discard', onCancel, onConfirm };
  const user = userEvent.setup();
  const view = render(<ConfirmDialog {...props} />);
  const dialog = within(screen.getByRole('dialog', { name: 'Discard draft?' }));
  expect(dialog.getByText('The saved version stays.')).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(onCancel.mock.calls).toEqual([[{}]]);
  expect(onConfirm.mock.calls).toEqual([]);
  await user.click(dialog.getByRole('button', { name: 'Discard' }));
  expect(onConfirm.mock.calls).toEqual([[{}]]);
  view.rerender(<ConfirmDialog {...props} cancelLabel="Keep editing" />);
  expect(screen.getByRole('button', { name: 'Keep editing' })).toBeVisible();
  view.rerender(<ConfirmDialog {...props} open={false} />);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it("the fixture tabs expose the active content and deliver only enabled selections", async () => {
  const { Tabs } = fakeAdminKit().components;
  const onValueChange = vi.fn();
  const user = userEvent.setup();
  const items = [{ id: 'source', label: 'Source', content: 'Source body' }, { id: 'preview', label: 'Preview', content: 'Preview body' },
    { id: 'locked', label: 'Locked', content: null, disabled: true }];
  const view = render(<Tabs label="Editor" value="source" items={items} onValueChange={onValueChange} />);
  expect(screen.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('Source body')).toBeVisible();
  await user.click(screen.getByRole('tab', { name: 'Locked' }));
  await user.click(screen.getByRole('tab', { name: 'Preview' }));
  expect(onValueChange.mock.calls).toEqual([[{ value: 'preview' }]]);
  view.rerender(<Tabs label="Editor" value="preview" items={items} onValueChange={onValueChange} />);
  expect(screen.getByRole('tab', { name: 'Preview' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('Preview body')).toBeVisible();
  expect(screen.queryByText('Source body')).toBeNull();
});

it("the fixture status components retain copy, tone, progress label and lightbox closing", async () => {
  const { Notice, Spinner, Badge, Lightbox, Toast } = fakeAdminKit().components;
  const onClose = vi.fn();
  const onDismiss = vi.fn();
  const user = userEvent.setup();
  const view = render(<>
    <Notice tone="warning">Unsaved changes</Notice><Spinner label="Reading page" /><Badge tone="success">Published</Badge>
    <Toast message="Saved revision 8" tone="success" onDismiss={onDismiss} />
    <Lightbox open title="Image preview" onClose={onClose}>Full image</Lightbox>
  </>);
  expect(screen.getByText('Unsaved changes')).toHaveAttribute('data-tone', 'warning');
  expect(screen.getByRole('progressbar', { name: 'Reading page' })).toBeVisible();
  expect(screen.getByText('Published')).toHaveAttribute('data-tone', 'success');
  expect(screen.getByText('Saved revision 8')).toHaveAttribute('role', 'status');
  expect(within(screen.getByRole('dialog', { name: 'Image preview' })).getByText('Full image')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Close' }));
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(onClose.mock.calls).toEqual([[]]);
  expect(onDismiss).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'click' }));
  view.rerender(<><Lightbox open={false} title="Image preview" onClose={onClose} /><Toast message="Save failed" role="alert" /></>);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
});

it("the fixture model select includes extra choices and the HTML editor delivers exact input", async () => {
  const { SearchableModelSelect, HtmlEditor, IconButton } = fakeAdminKit().components;
  // This fixture exercises the editor binding even though hosts can omit it.
  if (!HtmlEditor) throw new Error("The testing kit must supply an HTML editor");
  const onModel = vi.fn();
  const onHtml = vi.fn();
  const onPress = vi.fn();
  const user = userEvent.setup();
  const props = { ariaLabel: 'Model', searchPlaceholder: 'Search models', value: 'standard', models: [{ id: 'standard', label: 'Standard' }], onChange: onModel };
  const view = render(<><SearchableModelSelect {...props} additionalOptions={[{ value: 'custom', label: 'Custom model' }]} />
    <HtmlEditor html="" onChange={onHtml} /><IconButton label="Add attachment" onPress={onPress}>+</IconButton></>);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Model' }), 'custom');
  await user.type(screen.getByRole('textbox'), '<');
  await user.click(screen.getByRole('button', { name: 'Add attachment' }));
  expect(onModel.mock.calls).toEqual([['custom']]);
  expect(onHtml.mock.calls).toEqual([['<']]);
  expect(onPress.mock.calls).toEqual([[{}]]);
  view.rerender(<SearchableModelSelect {...props} />);
  expect(screen.queryByRole('option', { name: 'Custom model' })).toBeNull();
  expect(screen.getByRole('option', { name: 'Standard' })).toHaveValue('standard');
});

it("the fixture locale and agent hooks use stable translators and explicit handle overrides", () => {
  const { hooks, chat } = fakeAdminKit();
  const { result, rerender } = renderHook(() => ({ locale: hooks.useAdminLocale({}), t: hooks.useT(), i18n: hooks.useI18n(), chatT: chat.useT(),
    omitted: hooks.useAgentHandle({}), explicit: hooks.useAgentHandle({ agentHandle: 'save-page' }), suppressed: hooks.useAgentHandle({ agentHandle: false }) }));
  expect(result.current.locale).toBe('en');
  expect(result.current.i18n.locale).toBe('en');
  expect(result.current.t('Saved {count} of {total}', { count: 0 })).toBe('Saved 0 of {total}');
  expect(result.current.i18n.t('Hello {name}', { name: 'Ada' })).toBe('Hello Ada');
  expect(result.current.chatT('Send')).toBe('Send');
  expect([result.current.omitted, result.current.explicit, result.current.suppressed]).toEqual(['fake-handle', 'save-page', undefined]);
  const translator = result.current.t;
  rerender();
  expect(result.current.t).toBe(translator);
});

it("the fixture confirm controller delivers distinct actions and reports dismissal", () => {
  const { hooks } = fakeAdminKit();
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  const { result, rerender } = renderHook(({ pending }) => hooks.useConfirmController({
    open: true, title: 'Discard?', body: 'Saved version stays', confirmLabel: 'Discard', pending, onCancel, onConfirm,
  }), { initialProps: { pending: true } });
  expect(result.current.pending).toBe(true);
  result.current.cancel.onPress?.({});
  expect(onCancel.mock.calls).toEqual([[{}]]);
  expect(onConfirm.mock.calls).toEqual([]);
  result.current.confirm.onPress?.({});
  expect(onConfirm.mock.calls).toEqual([[{}]]);
  expect(result.current.requestDismiss({ reason: 'close' })).toBe(true);
  expect(onCancel.mock.calls).toEqual([[{}], [{}]]);
  rerender({ pending: false });
  expect(result.current.pending).toBe(false);
});

it("the fixture file tree reports paths, selection and flat-list accessibility metadata", () => {
  const { hooks } = fakeAdminKit();
  const onOpen = vi.fn();
  const files = ['src/main.ts', 'README.md', 'assets/logo.svg'].map(relativePath => ({ relativePath, sizeBytes: 0, content: null, omitted: null }));
  const { result } = renderHook(() => hooks.useAgentPluginFileTree({ files, selectedPath: 'README.md', onOpen }));
  expect(result.current.rows.map(row => ({ key: row.key, name: row.name, path: row.path, selected: row.selected, depth: row.depth, setSize: row.setSize, posInSet: row.posInSet, tabIndex: row.tabIndex }))).toEqual([
    { key: 'file:src/main.ts', name: 'main.ts', path: 'src/main.ts', selected: false, depth: 1, setSize: 3, posInSet: 1, tabIndex: 0 },
    { key: 'file:README.md', name: 'README.md', path: 'README.md', selected: true, depth: 1, setSize: 3, posInSet: 2, tabIndex: -1 },
    { key: 'file:assets/logo.svg', name: 'logo.svg', path: 'assets/logo.svg', selected: false, depth: 1, setSize: 3, posInSet: 3, tabIndex: -1 },
  ]);
  result.current.rows.find(row => row.path === 'README.md')!.onClick();
  expect(onOpen.mock.calls).toEqual([[{ path: 'README.md' }]]);
});

it("the fixture wired clipboard and panel position keep independent local state", async () => {
  const { hooks } = fakeAdminKit();
  const panelArgs = { open: true, triggerRef: createRef<HTMLButtonElement>(), panelRef: createRef<HTMLDivElement>(), searchInputRef: createRef<HTMLInputElement>(), showSearch: false, onOutOfView: vi.fn() };
  const { result } = renderHook(() => ({ clipboard: hooks.useWiredCopyToClipboard(), panel: hooks.usePanelPosition(panelArgs) }));
  expect(result.current.clipboard.copied).toBe(false);
  expect(result.current.panel.position).toBeNull();
  const position = { top: 21, left: 8, width: 180, maxHeight: 250 };
  act(() => result.current.panel.setPosition(position));
  await act(async () => { expect(await result.current.clipboard.copy('fixture copy')).toBe(true); });
  expect(result.current.clipboard.copied).toBe(true);
  expect(result.current.panel.position).toEqual(position);
  act(() => result.current.panel.setPosition(null));
  expect(result.current.panel.position).toBeNull();
});

it("the fixture dropdown closes explicitly and identifies missing selections", () => {
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => hooks.useSelectDropdown({ value: 'removed', options: [{ value: 'one', label: 'One' }], onChange: vi.fn() }));
  expect(result.current.selectedOption).toBeNull();
  act(() => result.current.openPanel());
  expect(result.current.open).toBe(true);
  expect(result.current.optionId(3)).toBe('fake-listbox-option-3');
  act(() => result.current.closePanel({ refocusTrigger: false }));
  expect(result.current.open).toBe(false);
});

it("the fixture backup isolates entries and instances, uses explicit principals, and really clears", () => {
  const { values } = fakeAdminKit();
  const options = { keyPrefix: 'test-', getStorage: () => localStorage };
  const first = values.createStandingDraftLocalBackup(options);
  const second = values.createStandingDraftLocalBackup(options);
  const draft = { bodyFormat: 'html' as const, bodyHtml: '<p>Local draft</p>', title: 'Recovered', slug: 'recovered', baseVersion: 7 };
  first.write({ entryId: 'one', draft, savedAt: '2026-11-29T00:00:00Z' });
  first.write({ entryId: 'two', draft: { ...draft, title: 'Second draft' }, savedAt: '2026-11-30T00:00:00Z' }, { principalId: 'owner' });
  expect(first.read({ entryId: 'one' })).toEqual({ ...draft, savedAt: '2026-11-29T00:00:00Z', savedByPrincipalId: 'fake-local-backup' });
  expect(second.read({ entryId: 'one' })).toBeNull();
  expect(first.read({ entryId: 'two' })).toEqual({ ...draft, title: 'Second draft', savedAt: '2026-11-30T00:00:00Z', savedByPrincipalId: 'owner' });
  expect(first.read({ entryId: 'two' }, { principalId: null })).toBeNull();
  first.clear({ entryId: 'one' });
  expect(first.read({ entryId: 'one' })).toBeNull();
  expect(first.read({ entryId: 'two' })?.title).toBe('Second draft');
});

it("the fixture permission and tab rules distinguish active, absent and disallowed choices", () => {
  const { values } = fakeAdminKit();
  const tabs = [{ id: 'first', label: 'First' }, { id: 'second', label: 'Second' }];
  expect(tabs.map(tab => values.resolveTabBarTabIndex({ tabs, activeId: 'second', tab }))).toEqual([-1, 0]);
  expect(values.hasPermission({ permissions: ['read', 'write'], permission: 'write' })).toBe(true);
  expect(values.hasPermission({ permissions: ['read', 'write'], permission: 'delete' })).toBe(false);
  expect(values.readableTextColor({ hex: '#fff' })).toBe('white');
  expect(values.readableTextColor({ hex: '#ffffff' })).toBe('black');
  expect(values.mergeSaveStates({ states: [{ status: 'saved' }, { status: 'saving' }] })).toEqual({ status: 'saving' });
});

it("the fixture refresh guard requires every acceptance condition", () => {
  const { canAcceptRefresh } = fakeAdminKit().values;
  const ready = { timerPending: false, hasUnsavedEdits: false, mounted: true, commitsUnchanged: true };
  expect(canAcceptRefresh(ready)).toBe(true);
  expect(canAcceptRefresh({ ...ready, timerPending: true })).toBe(false);
  expect(canAcceptRefresh({ ...ready, hasUnsavedEdits: true })).toBe(false);
  expect(canAcceptRefresh({ ...ready, mounted: false })).toBe(false);
  expect(canAcceptRefresh({ ...ready, commitsUnchanged: false })).toBe(false);
});

it("the fixture interval honors its period and stops future ticks", () => {
  vi.useFakeTimers();
  try {
    const tick = vi.fn();
    const stop = fakeAdminKit().values.startVisibleInterval({ tick, periodMs: 250 });
    vi.advanceTimersByTime(249);
    expect(tick.mock.calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(tick.mock.calls).toEqual([[]]);
    stop();
    vi.advanceTimersByTime(1000);
    expect(tick.mock.calls).toEqual([[]]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("the fixture execution adapter forwards detection and refuses network connections", async () => {
  const { values } = fakeAdminKit();
  const agents = [{ id: 'local-agent', label: 'Local agent', installed: true }];
  const transport = {
    detectExecutionAgents: vi.fn(async () => ({ data: agents })),
    testExecutionConnection: vi.fn(), testExecutionAgent: vi.fn(), listExecutionModels: vi.fn(),
  };
  const port = values.createExecutionHttpAdapter({ transport }).createPort();
  await expect(port.detectLocalAgents()).resolves.toEqual(agents);
  expect(transport.detectExecutionAgents.mock.calls).toEqual([[{}]]);
  await expect(port.testConnection({ protocol: 'openai', providerId: 'chosen-provider', baseUrl: 'https://provider.test', apiKey: 'not-real', model: 'chosen' }))
    .resolves.toEqual({ ok: false, message: 'fake-kit' });
  expect(transport.testExecutionConnection.mock.calls).toEqual([]);
  await expect(values.createBrowserViewerClipboard().copyText('unwritten')).resolves.toBe(false);
});

it("the fixture recovery copy includes the saved draft timestamp", () => {
  const { values } = fakeAdminKit();
  const draft = { bodyFormat: 'html' as const, bodyHtml: '<p>Draft</p>', title: 'Draft', slug: 'draft', baseVersion: 7,
    savedAt: '2026-11-30T12:34:56Z', savedByPrincipalId: 'owner' };
  expect(values.standingDraftRecoveryMessage({ draft, t: key => `es:${key}` })).toBe('es:Unsaved draft from 2026-11-30T12:34:56Z');
});

it("the fixture provider requirement rule only requires an explicit true flag", () => {
  const { isProviderSettingRequired } = fakeAdminKit().values;
  expect(isProviderSettingRequired({ field: { required: true }, values: {} })).toBe(true);
  expect(isProviderSettingRequired({ field: { required: false }, values: {} })).toBe(false);
  // A malformed host descriptor can omit the required flag at runtime.
  const field = { required: false };
  Reflect.deleteProperty(field, 'required');
  expect(isProviderSettingRequired({ field, values: {} })).toBe(false);
});

it("the fixture chat title and slot keys handle absent data without inventing identifiers", () => {
  const { chat } = fakeAdminKit();
  expect(chat.deriveConversationTitle({ prompt: '1234567890'.repeat(5) })).toBe('1234567890123456789012345678901234567890');
  expect(chat.conversationTitleForDisplay({ title: null, titleSource: 'fallback' })).toBeNull();
  expect(chat.conversationTitleForDisplay({ title: 'Manual title', titleSource: 'manual', firstPrompt: 'Ignored' })).toBe('Manual title');
  expect(chat.midRunUserMessageSlotKey({ data: { messageId: 27 } })).toBe('27');
  expect(chat.mcpUiSurfaceSlotKey({ data: { id: 18 } })).toBe('18');
  for (const data of [undefined, null, 'text', 27, {}]) {
    expect(chat.mcpUiSurfaceSlotKey({ data })).toBeUndefined();
    expect(chat.midRunUserMessageSlotKey({ data })).toBeUndefined();
  }
});

it("the fixture history read returns an empty transcript when the port has no messages", async () => {
  const read = vi.fn(async () => ({ version: 'empty' }));
  const history = fakeAdminKit().chat.createConditionalHistoryRead({ read });
  await expect(history({ conversationId: 'missing' })).resolves.toEqual([]);
  expect(read.mock.calls).toEqual([[{ conversationId: 'missing' }, {}]]);
});

it("the fixture remembered conversation restores an existing id and forgets unknown or absent ids", () => {
  const { chat } = fakeAdminKit();
  const client = chat.createAssistantChatsClient({ ports: { statusOf: () => 500, sleep: async () => {}, reportPermanent: () => {}, requestRunPrefixes: [] } });
  const conversations = [{ id: 'kept', title: 'Kept chat', titleSource: 'manual' as const, messageCount: 1, createdAt: 10, updatedAt: 20 }];
  expect(client.resolveRememberedConversation({ remembered: 'kept', conversations, listFailed: false })).toBe('restore');
  expect(client.resolveRememberedConversation({ remembered: 'gone', conversations, listFailed: false })).toBe('forget');
  expect(client.resolveRememberedConversation({ remembered: null, conversations, listFailed: false })).toBe('forget');
});

it("the fixture tooltip leave action hides an open tip", () => {
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => hooks.useInfoTip());
  act(() => result.current.show());
  expect(result.current.open).toBe(true);
  act(() => result.current.leave());
  expect(result.current.open).toBe(false);
});

it.each([
  { tabs: [{ id: 'first', label: 'First', panel: null }, { id: 'second', label: 'Second', panel: null }], initialActiveTabId: 'second', expected: 'second' },
  { tabs: [{ id: 'first', label: 'First', panel: null }], initialActiveTabId: undefined, expected: 'first' },
  { tabs: [], initialActiveTabId: undefined, expected: null },
])("the fixture tabbed dialog starts at $expected and accepts a new selection", ({ tabs, initialActiveTabId, expected }) => {
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => hooks.useTabbedDialog({ tabs, ...(initialActiveTabId === undefined ? {} : { initialActiveTabId }) }));
  expect(result.current.activeTabId).toBe(expected);
  act(() => result.current.setActiveTabId('requested'));
  expect(result.current.activeTabId).toBe('requested');
});

it("the fixture native dialog follows controlled visibility and forwards a cancel request", () => {
  const { hooks } = fakeAdminKit();
  const onClose = vi.fn();
  function Dialog({ open }: { open: boolean }) {
    const view = hooks.useNativeDialog({ open, title: 'Fixture dialog', onClose });
    return <dialog {...view.props} aria-label="Fixture dialog">Draft details</dialog>;
  }
  const view = render(<Dialog open />);
  const dialog = screen.getByRole('dialog', { name: 'Fixture dialog' });
  expect(dialog).toHaveAttribute('open');
  // Browser-originated cancel is the adapter input; native Escape routing belongs to the host.
  fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }));
  expect(onClose.mock.calls).toEqual([[{}]]);
  view.rerender(<Dialog open={false} />);
  expect(dialog).not.toHaveAttribute('open');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it("the fixture source helpers retain explicit labels, placeholders and integrity errors", () => {
  const { values } = fakeAdminKit();
  expect(values.isEditorSourceError({ error: Object.assign(new Error('Unsafe source'), { code: 'EDITOR_SOURCE_INTEGRITY' }) })).toBe(true);
  expect(values.isEditorSourceError({ error: { code: 'EDITOR_SOURCE_INTEGRITY' } })).toBe(false);
  expect(values.resolveAccentColor({ value: '' })).toBe('black');
  expect(values.normalizeAccentColor({ value: '' })).toBeNull();
  expect(values.resolveAccentColor({ value: 'navy' })).toBe('navy');
  expect(values.normalizeAccentColor({ value: 'navy' })).toBe('navy');
  expect(values.resolveSelectTriggerLabel({ selectedOption: { value: 'a', label: 'Chosen option' }, placeholder: 'Ignored' }))
    .toEqual({ text: 'Chosen option', className: 'fake-select-value' });
  expect(values.resolveSelectTriggerLabel({ selectedOption: null, placeholder: undefined }))
    .toEqual({ text: '', className: 'fake-select-placeholder' });
  expect(values.sourceDisplayLabel({ source: { id: 'fallback', label: 'Explicit', fields: { url: 'https://ignored.test' } }, fieldSpecs: [] })).toBe('Explicit');
  expect(values.sourceDisplayLabel({ source: { id: 'fallback', fields: {} }, fieldSpecs: [] })).toBe('fallback');
});

it("the fixture renderer registry isolates instances and uses safe fallbacks after unregister", () => {
  const { chat } = fakeAdminKit();
  const registry = chat.createExtEventRendererRegistry();
  const isolated = chat.createExtEventRendererRegistry();
  const renderer = () => null;
  const remove = registry.register({ name: 'question', renderer }, { slotKey: () => 'answer' });
  registry.register({ name: 'notice', renderer });
  expect(registry.slot({ name: 'question', data: {} })).toBe('question:answer');
  expect(registry.slot({ name: 'notice', data: {} })).toBe('notice:');
  expect(registry.hasTerminalNotice({ name: 'notice', events: [1] })).toBe(false);
  expect(isolated.get({ name: 'question' })).toBeUndefined();
  remove();
  expect(registry.get({ name: 'question' })).toBeUndefined();
  expect(registry.slot({ name: 'question', data: {} })).toBe('question:');
  expect(registry.hasTerminalNotice({ name: 'question', events: [1] })).toBe(false);
  expect(registry.get({ name: 'notice' })).toBe(renderer);
});

it("the fixture chat posters refuse delivery without making a server request", async () => {
  const { chat } = fakeAdminKit();
  const fetch = vi.fn<typeof globalThis.fetch>();
  const required = { baseUrl: 'https://daemon.test', fetch };
  await expect(chat.createMidRunMessagePoster(required)({ runId: 'run-7', text: 'Continue' })).resolves.toBe('not-running');
  const answer = chat.createTypedAnswerPoster({ ...required, toolName: 'ask-choice' });
  expect(answer.toolName).toBe('ask-choice');
  await expect(answer({ text: 'Approve' })).resolves.toBe('not-pending');
  await expect(chat.createA2uiActionPoster({ ...required, path: '/action', reportFailure: vi.fn() })('run-7', { action: 'approve' }))
    .resolves.toEqual({ ok: false, reason: 'fake-kit' });
  expect(fetch.mock.calls).toEqual([]);
});

it("the fixture chat provider keeps its child controls usable and the settings dialog follows open", async () => {
  const { JiniChatProvider, ChatSettingsDialog } = fakeAdminKit().chat;
  const onPress = vi.fn();
  const transport = { startRun: async () => ({ runId: 'run-1' }), reattachRun: async () => {}, fetchRunStatus: async () => null, stopRun: async () => {} };
  const settings = { onClose: vi.fn(), displaySections: [], permissions: { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() } };
  const view = render(<JiniChatProvider transport={transport}>
    <button type="button" onClick={onPress}>Child action</button><ChatSettingsDialog {...settings} open />
  </JiniChatProvider>);
  expect(screen.getByRole('dialog')).toHaveAttribute('data-testid', 'fake-chat-settings-dialog');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Child action' }));
  expect(onPress).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'click' }));
  view.rerender(<JiniChatProvider transport={transport}><ChatSettingsDialog {...settings} open={false} /></JiniChatProvider>);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it("the fixture theme defaults system preference to light and retains an explicit dark choice", () => {
  const { theme } = fakeAdminKit();
  expect(theme.resolveColorScheme({ preference: 'system' })).toBe('light');
  expect(theme.resolveColorScheme({ preference: 'light' })).toBe('light');
  expect(theme.resolveColorScheme({ preference: 'dark' })).toBe('dark');
});
