import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useRef, useState, type FormEvent } from "react";
import { expect, it, vi } from "vitest";
import type { UserFacingError } from "@jini-ai/core";
import type { AdminKit, AdminKitHooks } from "../kit.js";
import { fakeAdminKit, fixtureQuery } from "../testing-kit.js";

it("fake native dialog follows the controlled open prop and forwards native cancellation", () => {
  const { hooks } = fakeAdminKit();
  const onClose = vi.fn();
  function Dialog({ open, ready = true }: { open: boolean; ready?: boolean }) {
    const { props } = hooks.useNativeDialog({ open, title: "Draft", onClose });
    return ready ? <dialog {...props} aria-label="Draft">Pending work</dialog> : null;
  }
  const view = render(<Dialog open={false} ready={false} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<Dialog open />);
  const dialog = screen.getByRole("dialog", { name: "Draft" });
  expect(dialog).toHaveAttribute("open");
  // jsdom has no top layer: this checks event forwarding, not browser Escape routing.
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(onClose.mock.calls).toEqual([[{}]]);
  view.rerender(<Dialog open={false} />);
  expect(dialog).not.toHaveAttribute("open");
});

it("ext renderer registries keep custom slot keys and terminal notices private to their own instance", () => {
  const { chat } = fakeAdminKit();
  const registry = chat.createExtEventRendererRegistry();
  const other = chat.createExtEventRendererRegistry();
  const renderer = () => "Card body";
  const slotKey = vi.fn(({ data }: { data: unknown }) => data === "surface-a" ? "a" : undefined);
  const terminalNotice = vi.fn(({ events }: { events: readonly unknown[] }) => events.includes("finished"));
  const unregister = registry.register({ name: "card", renderer }, { slotKey, terminalNotice });
  expect(registry.get({ name: "card" })).toBe(renderer);
  expect(registry.slot({ name: "card", data: "surface-a" })).toBe("card:a");
  expect(registry.slot({ name: "card", data: "unknown" })).toBe("card:");
  expect(registry.hasTerminalNotice({ name: "card", events: ["finished"] })).toBe(true);
  expect(registry.hasTerminalNotice({ name: "card", events: [] })).toBe(false);
  expect(other.get({ name: "card" })).toBeUndefined();
  unregister();
  expect(registry.get({ name: "card" })).toBeUndefined();
  expect(registry.slot({ name: "card", data: "surface-a" })).toBe("card:");
  expect(registry.hasTerminalNotice({ name: "card", events: ["finished"] })).toBe(false);
  registry.register({ name: "plain", renderer });
  expect(registry.slot({ name: "plain", data: "surface-a" })).toBe("plain:");
  expect(registry.hasTerminalNotice({ name: "plain", events: ["finished"] })).toBe(false);
  registry.clear();
  expect(registry.get({ name: "plain" })).toBeUndefined();
  expect(slotKey.mock.calls).toEqual([[{ data: "surface-a" }], [{ data: "unknown" }]]);
  expect(terminalNotice.mock.calls).toEqual([[{ events: ["finished"] }], [{ events: [] }]]);
});

it("confirmation and lightbox fixtures expose their content only while open and deliver each action separately", async () => {
  const { ConfirmDialog, Lightbox } = fakeAdminKit().components;
  const cancel = vi.fn();
  const confirm = vi.fn(async () => {});
  const close = vi.fn();
  const user = userEvent.setup();
  const view = render(<><ConfirmDialog open title="Replace draft?" body="This overwrites the saved body."
    onCancel={cancel} onConfirm={confirm} confirmLabel="Replace" />
    <Lightbox open title="Image preview" onClose={close}>Original image</Lightbox></>);
  const confirmation = within(screen.getByRole("dialog", { name: "Replace draft?" }));
  expect(confirmation.getByText("This overwrites the saved body.")).toBeVisible();
  await user.click(confirmation.getByRole("button", { name: "Cancel" }));
  expect(cancel.mock.calls).toEqual([[{}]]);
  expect(confirm.mock.calls).toEqual([]);
  await user.click(confirmation.getByRole("button", { name: "Replace" }));
  expect(confirm.mock.calls).toEqual([[{}]]);
  expect(screen.getByRole("dialog", { name: "Image preview" })).toHaveTextContent("Original image");
  await user.click(within(screen.getByRole("dialog", { name: "Image preview" })).getByRole("button", { name: "Close" }));
  expect(close.mock.calls).toEqual([[]]);
  view.rerender(<><ConfirmDialog open={false} title="Replace draft?" onCancel={cancel} onConfirm={confirm} confirmLabel="Replace" />
    <Lightbox open={false} title="Image preview" onClose={close}>Original image</Lightbox></>);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("tab and model fixtures keep selected content, disable unavailable options and forward chosen IDs", async () => {
  const { Tabs, SearchableModelSelect } = fakeAdminKit().components;
  const onTab = vi.fn();
  const onModel = vi.fn();
  const user = userEvent.setup();
  const view = render(<><Tabs label="Editor" value="source" onValueChange={onTab} items={[
    { id: "source", label: "Source", content: <p>Source body</p> },
    { id: "preview", label: "Preview", content: <p>Preview body</p> },
    { id: "locked", label: "Locked", content: null, disabled: true },
  ]} /><SearchableModelSelect models={[{ id: "small", label: "Small" }]} additionalOptions={[{ value: "custom", label: "Custom" }]}
    value="small" onChange={onModel} ariaLabel="Model" searchPlaceholder="Search models" /></>);
  expect(screen.getByText("Source body")).toBeVisible();
  expect(screen.queryByText("Preview body")).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Locked" }));
  expect(onTab.mock.calls).toEqual([]);
  await user.click(screen.getByRole("tab", { name: "Preview" }));
  expect(onTab.mock.calls).toEqual([[{ value: "preview" }]]);
  await user.selectOptions(screen.getByRole("combobox", { name: "Model" }), "custom");
  expect(onModel.mock.calls).toEqual([["custom"]]);
  view.rerender(<SearchableModelSelect models={[{ id: "small", label: "Small" }]} value="small" onChange={onModel} ariaLabel="Model" searchPlaceholder="Search models" />);
  expect(screen.queryByRole("option", { name: "Custom" })).toBeNull();
});

it("HTML, notice and toast fixtures preserve edited source, tones and dismissal", async () => {
  const { HtmlEditor, Notice, Spinner, Badge, Toast } = fakeAdminKit().components;
  const change = vi.fn();
  const dismiss = vi.fn();
  const user = userEvent.setup();
  function Editor() {
    const [html, setHtml] = useState("");
    return <HtmlEditor html={html} onChange={value => { change(value); setHtml(value); }} />;
  }
  const view = render(<><Editor /><Notice tone="warning">Read only</Notice>
    <Spinner label="Loading media" /><Badge tone="success">Published</Badge>
    <Toast message="Write failed" role="alert" tone="error" onDismiss={dismiss} /></>);
  await user.type(screen.getByRole("textbox"), "<p>");
  expect(change.mock.calls).toEqual([["<"], ["<p"], ["<p>"]]);
  expect(screen.getByRole("textbox")).toHaveValue("<p>");
  expect(screen.getByRole("status")).toHaveTextContent("Read only");
  expect(screen.getByRole("status")).toHaveAttribute("data-tone", "warning");
  expect(screen.getByRole("progressbar", { name: "Loading media" })).toBeVisible();
  expect(screen.getByText("Published")).toHaveAttribute("data-tone", "success");
  expect(screen.getByRole("alert")).toHaveTextContent("Write failed");
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
  view.rerender(<Toast message="Saved" />);
  expect(screen.getByRole("status")).toHaveTextContent("Saved");
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

it("fake translation hooks interpolate supplied variables and preserve unresolved placeholders", () => {
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => ({ t: hooks.useT(), locale: hooks.useAdminLocale({}, {}), i18n: hooks.useI18n() }));
  expect(result.current.locale).toBe("en");
  expect(result.current.i18n.locale).toBe("en");
  expect(result.current.t("Saved {count} for {name}; {unknown}", { count: 7, name: "Ada" })).toBe("Saved 7 for Ada; {unknown}");
  expect(result.current.t("Hello {name}")).toBe("Hello {name}");
  expect(result.current.i18n.t("Deleted {count}", { count: 2 })).toBe("Deleted 2");
});

it("fake confirmation controller forwards confirm, cancel and dismissal through their declared ports", async () => {
  const { hooks } = fakeAdminKit();
  const onCancel = vi.fn();
  const onConfirm = vi.fn(async () => {});
  const { result } = renderHook(() => hooks.useConfirmController({ open: true, title: "Delete?", confirmLabel: "Delete", pending: true, onCancel, onConfirm }));
  expect(result.current.pending).toBe(true);
  act(() => result.current.cancel.onPress!({}));
  expect(onCancel.mock.calls).toEqual([[{}]]);
  await act(async () => { await result.current.confirm.onPress!({}); });
  expect(onConfirm.mock.calls).toEqual([[{}]]);
  expect(result.current.requestDismiss({ reason: "escape" })).toBe(true);
  expect(onCancel.mock.calls).toEqual([[{}], [{}]]);
});

it("fake file tree identifies nested files by path and forwards the selected file to the host", async () => {
  const { hooks } = fakeAdminKit();
  const onOpen = vi.fn();
  function Tree() {
    const tree = hooks.useAgentPluginFileTree({ files: [
      { relativePath: "src/main.ts", sizeBytes: 12, content: "export {}", omitted: null },
      { relativePath: "docs/guide.md", sizeBytes: 8, content: "Guide", omitted: null },
    ], selectedPath: "docs/guide.md", onOpen });
    return <div>{tree.rows.map(row => <button key={row.key} onClick={row.onClick} aria-pressed={row.selected}>{row.name}</button>)}</div>;
  }
  const user = userEvent.setup();
  render(<Tree />);
  expect(screen.getByRole("button", { name: "guide.md" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "main.ts" })).toHaveAttribute("aria-pressed", "false");
  await user.click(screen.getByRole("button", { name: "main.ts" }));
  expect(onOpen.mock.calls).toEqual([[{ path: "src/main.ts" }]]);
});

it("fake tip leave hides a shown tip and a cleared dropdown has no selected option", () => {
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => ({ tip: hooks.useInfoTip(), select: hooks.useSelectDropdown({ value: "gone", options: [], onChange: vi.fn() }) }));
  act(() => result.current.tip.show());
  expect(result.current.tip.open).toBe(true);
  act(() => result.current.tip.leave());
  expect(result.current.tip.open).toBe(false);
  act(() => result.current.select.openPanel());
  expect(result.current.select.open).toBe(true);
  expect(result.current.select.selectedOption).toBeNull();
  act(() => result.current.select.closePanel({ refocusTrigger: false }));
  expect(result.current.select.open).toBe(false);
});

it("local backup distinguishes an anonymous refusal from a missing principal and clearing deletes the saved row", () => {
  const backup = fakeAdminKit().values.createStandingDraftLocalBackup({ keyPrefix: "draft:", getStorage: () => {
    throw new Error("The in-memory fake must not access browser storage");
  } });
  const draft = { bodyFormat: "html" as const, bodyHtml: "<p>Unsaved</p>", title: "Local", slug: "local", baseVersion: 3 };
  backup.write({ entryId: "page-a", draft, savedAt: "2026-11-29T10:00:00Z" }, { principalId: null });
  expect(backup.read({ entryId: "page-a" })).toBeNull();
  backup.write({ entryId: "page-a", draft, savedAt: "2026-11-29T10:00:00Z" });
  expect(backup.read({ entryId: "page-a" })).toEqual({ ...draft, savedAt: "2026-11-29T10:00:00Z", savedByPrincipalId: "fake-local-backup" });
  expect(backup.read({ entryId: "page-a" }, { principalId: null })).toBeNull();
  backup.clear({ entryId: "page-a" });
  expect(backup.read({ entryId: "page-a" })).toBeNull();
});

it("fake source labels and conversation titles prefer explicit labels including intentionally blank ones", () => {
  const { values, chat } = fakeAdminKit();
  const fieldSpecs = [{ key: "endpoint", label: "Endpoint", kind: "url" as const }];
  expect(values.sourceDisplayLabel({ source: { id: "server-a", label: "", fields: { endpoint: "https://a.test" } }, fieldSpecs })).toBe("");
  expect(values.sourceDisplayLabel({ source: { id: "server-a", fields: { endpoint: "https://a.test" } }, fieldSpecs })).toBe("https://a.test");
  expect(values.sourceDisplayLabel({ source: { id: "server-a", fields: {} }, fieldSpecs: [] })).toBe("server-a");
  expect(chat.conversationTitleForDisplay({ title: "Pinned", titleSource: "manual", firstPrompt: "Question" })).toBe("Pinned");
  expect(chat.conversationTitleForDisplay({ title: null, titleSource: "fallback", firstPrompt: "Question" })).toBe("Question");
  expect(chat.conversationTitleForDisplay({ title: null, titleSource: "fallback" })).toBeNull();
  expect(chat.mcpUiSurfaceSlotKey({ data: { id: 17 } })).toBe("17");
  expect(chat.mcpUiSurfaceSlotKey({ data: null })).toBeUndefined();
  expect(chat.midRunUserMessageSlotKey({ data: { messageId: "turn-3" } })).toBe("turn-3");
  expect(chat.midRunUserMessageSlotKey({ data: {} })).toBeUndefined();
});

it("fake history reader passes the selected conversation and treats an omitted message list as empty", async () => {
  const read = vi.fn<Parameters<AdminKit["chat"]["createConditionalHistoryRead"]>[0]["read"]>();
  read.mockResolvedValueOnce({ messages: [{ id: "message-1", role: "assistant", content: "Saved answer" }] }).mockResolvedValueOnce({});
  const load = fakeAdminKit().chat.createConditionalHistoryRead({ read });
  await expect(load({ conversationId: "conversation-a" })).resolves.toEqual([{ id: "message-1", role: "assistant", content: "Saved answer" }]);
  await expect(load({ conversationId: "conversation-b" })).resolves.toEqual([]);
  expect(read.mock.calls).toEqual([[{ conversationId: "conversation-a" }, {}], [{ conversationId: "conversation-b" }, {}]]);
});

it("the fake execution adapter reads the injected discovery transport and propagates its failures", async () => {
  const transport: Parameters<AdminKit["values"]["createExecutionHttpAdapter"]>[0]["transport"] = {
    detectExecutionAgents: vi.fn(async () => ({ data: [] })),
    testExecutionAgent: async () => { throw new Error("Unexpected agent probe"); },
    testExecutionConnection: async () => { throw new Error("Unexpected connection probe"); },
    listExecutionModels: async () => { throw new Error("Unexpected model discovery"); },
  };
  const port = fakeAdminKit().values.createExecutionHttpAdapter({ transport }).createPort();
  await expect(port.detectLocalAgents()).resolves.toEqual([]);
  expect(vi.mocked(transport.detectExecutionAgents).mock.calls).toEqual([[{}]]);
  const refusal = new Error("Discovery unavailable");
  vi.mocked(transport.detectExecutionAgents).mockRejectedValueOnce(refusal);
  await expect(port.detectLocalAgents()).rejects.toBe(refusal);
});

it("the fake conversation resolver restores only an ID that is still in the returned list", () => {
  const unexpected = () => { throw new Error("The fake resolver must not perform I/O"); };
  const client = fakeAdminKit().chat.createAssistantChatsClient({ ports: {
    statusOf: unexpected, sleep: unexpected, reportPermanent: unexpected, requestRunPrefixes: [],
  } });
  const row = { id: "saved", title: "Saved conversation", titleSource: "manual" as const, messageCount: 1, createdAt: 1, updatedAt: 2 };
  const conversations = [{ ...row, id: "unrelated" }, row];
  expect(client.resolveRememberedConversation({ remembered: "saved", conversations, listFailed: false })).toBe("restore");
  expect(client.resolveRememberedConversation({ remembered: "missing", conversations, listFailed: false })).toBe("forget");
  expect(client.resolveRememberedConversation({ remembered: null, conversations, listFailed: false })).toBe("forget");
});

it("fake color and dropdown label rules keep explicit choices and supply their documented defaults", () => {
  const { values } = fakeAdminKit();
  expect(values.resolveAccentColor({ value: "rebeccapurple" })).toBe("rebeccapurple");
  expect(values.resolveAccentColor({ value: "" })).toBe("black");
  expect(values.resolveAccentColor({ value: undefined })).toBe("black");
  expect(values.normalizeAccentColor({ value: "" })).toBeNull();
  expect(values.normalizeAccentColor({ value: null })).toBeNull();
  expect(values.normalizeAccentColor({ value: "navy" })).toBe("navy");
  expect(values.resolveSelectTriggerLabel({ selectedOption: { value: "host-id", label: "Host choice" }, placeholder: "Choose" }))
    .toEqual({ text: "Host choice", className: "fake-select-value" });
  expect(values.resolveSelectTriggerLabel({ selectedOption: null, placeholder: "Choose" }))
    .toEqual({ text: "Choose", className: "fake-select-placeholder" });
  expect(values.resolveSelectTriggerLabel({ selectedOption: null, placeholder: undefined })).toEqual({ text: "", className: "fake-select-placeholder" });
});

it("the wired clipboard fake marks a successful copy without touching the browser clipboard", async () => {
  const { hooks } = fakeAdminKit();
  const { result } = renderHook(() => hooks.useWiredCopyToClipboard());
  expect(result.current.copied).toBe(false);
  await act(async () => { expect(await result.current.copy("Details to copy")).toBe(true); });
  expect(result.current.copied).toBe(true);
});

it("a fake tabbed dialog with no tabs starts unselected and retains an explicit selection", () => {
  const { hooks } = fakeAdminKit();
  const initialProps: Parameters<AdminKitHooks['useTabbedDialog']>[0] = { tabs: [] };
  const { result, rerender } = renderHook((props: typeof initialProps) => hooks.useTabbedDialog(props),
    { initialProps });
  expect(result.current.activeTabId).toBeNull();
  rerender({ tabs: [{ id: "language", label: "Language", panel: "Locale settings" }] });
  act(() => result.current.setActiveTabId("language"));
  expect(result.current.activeTabId).toBe("language");
});

it("the fake dirty guard asks its injected host only when tracked or untracked edits would be lost", () => {
  const { hooks } = fakeAdminKit();
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const host = { confirm, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const { result, rerender } = renderHook(({ title }) => hooks.useDirtyGuard({ current: { title }, original: { title: "Saved" } }, { host }),
    { initialProps: { title: "Saved" } });
  expect(result.current.isDirty).toBe(false);
  expect(result.current.confirmLeave()).toBe(true);
  expect(confirm.mock.calls).toEqual([]);
  expect(result.current.confirmLeave({}, { unsavedBeyondTracked: true })).toBe(false);
  rerender({ title: "Local revision" });
  expect(result.current.isDirty).toBe(true);
  expect(result.current.confirmLeave()).toBe(true);
  expect(confirm.mock.calls).toEqual([
    ["You have unsaved changes. Leave without saving?"], ["You have unsaved changes. Leave without saving?"],
  ]);
});

it("the fake focus trap wraps between its buttons but allows Tab through an empty container", async () => {
  const { hooks } = fakeAdminKit();
  function Trap({ empty }: { empty: boolean }) {
    const containerRef = useRef<HTMLDivElement>(null);
    hooks.useFocusTrap({ containerRef });
    return <><div ref={containerRef} tabIndex={empty ? 0 : -1} aria-label="Trap">
      {empty ? "No actions" : <><button>First</button><button>Last</button></>}
    </div><button>Outside</button></>;
  }
  const user = userEvent.setup();
  const view = render(<Trap empty={false} />);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Last" }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Last" }));
  view.rerender(<Trap empty />);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByLabelText("Trap"));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Outside" }));
});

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

it('buttons with no press callback remain ordinary accessible buttons without submitting their form', async () => {
  const { Button, IconButton } = fakeAdminKit().components;
  const submit = vi.fn((event: FormEvent<HTMLFormElement>) => event.preventDefault());
  render(<form onSubmit={submit}><Button>Read only action</Button><IconButton label="Read only icon">i</IconButton></form>);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Read only action' }));
  await user.click(screen.getByRole('button', { name: 'Read only icon' }));
  expect(screen.getByRole('button', { name: 'Read only action' })).toHaveAttribute('type', 'button');
  expect(screen.getByRole('button', { name: 'Read only icon' })).toHaveAttribute('type', 'button');
  expect(submit.mock.calls).toEqual([]);
});

it('a native-dialog content click leaves dismissal to the declared cancellation port', async () => {
  const { hooks } = fakeAdminKit();
  const onClose = vi.fn();
  function Dialog() {
    const { props } = hooks.useNativeDialog({ open: true, title: 'Review', onClose });
    return <dialog {...props} aria-label="Review"><button>Read content</button></dialog>;
  }
  render(<Dialog />);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Read content' }));
  expect(screen.getByRole('dialog', { name: 'Review' })).toHaveAttribute('open');
  expect(onClose.mock.calls).toEqual([]);
});
