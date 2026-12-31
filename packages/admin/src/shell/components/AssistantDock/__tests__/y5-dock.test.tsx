// @vitest-environment jsdom
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { AdminRecoveryProvider } from '../../../../core/react/bind-react.js';
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { StrictMode, useContext, useEffect, useState, type ComponentProps, type ReactNode } from "react";

import { bindAssistantDock } from "../AssistantDock.js";
import type { KitChatPaneProps } from "../../../../react/kit.js";
import { bindAssistantDockShell } from "../AssistantDock.binding.js";
import { bindAssistantDockState, useAssistantDockState } from "../AssistantDock.state.hooks.js";
import { bindDockChatPane } from "../DockChatPane.js";
import { bindExecutionConfig } from "../hooks/execution-config.hooks.js";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { subscribeStoredKeyRefresh } from "../hooks/execution-config-refresh.js";
import { useAssistantTransportSeam } from "../hooks/assistant-transport.hooks.js";
import { visibleAssistantRuntimePreferences } from "../assistant-runtime-preferences.js";
import { REPLY_LENGTH_OPTIONS } from "@jini-ai/core/contracts/agents/reply-length";
import { resolveSkillsAvailable } from "../hooks/composer-files.hooks.js";
import { FailureSurfaceContext } from "../AgentFailureCard.hooks.js";
import { DockLeadingAccessory } from "../DockLeadingAccessory.js";
import { FolderPathButton } from "../FolderPathButton.js";
import { dockSettingsMenuSections } from "../dock-header-rules.js";
import { CHAT_TOOL_CALL_OPTIONS, chatPaneDisplayProps } from "../chat-display-preferences.js";
import { composerFooterLeading, folderWindowOpenElsewhere, optionalChatPaneProps, voiceFooterAccessory } from "../assistant-dock-props.js";

test("stored-key refresh ignores unrelated namespaces and retains global refresh", () => {
  let notify!: (scope: readonly string[] | null) => void;
  const revalidate = vi.fn();
  const cleanup = vi.fn();
  const unsubscribe = subscribeStoredKeyRefresh({ revalidate, deps: {
    EXECUTION_NAMESPACE: "core.execution",
    subscribeToSettingsRefresh: listener => { notify = listener; return cleanup; },
  } });
  notify(["unrelated"]);
  expect(revalidate).not.toHaveBeenCalled();
  notify(["core.execution"]);
  notify(null);
  expect(revalidate).toHaveBeenCalledTimes(2);
  unsubscribe();
  expect(cleanup).toHaveBeenCalledOnce();
});


test("dock entry calls the supplied state hook once and mounts its pane", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const dock = result.current;
  const useAssistantDockStateHook = vi.fn(() => dock);
  const Dock = bindAssistantDock({ hooks: { useAssistantDockStateHook }, kit: {
    DockChatPane: ({ dock: value }) => <p>{value === dock ? "state" : "wrong state"}</p>,
  } });
  const useConversationDeepLink = vi.fn();
  render(<Dock query={null} principalId="owner" useConversationDeepLink={useConversationDeepLink} />);
  expect(screen.getByText("state")).toBeTruthy();
  expect(useAssistantDockStateHook).toHaveBeenCalledTimes(1);
  expect(useAssistantDockStateHook).toHaveBeenCalledWith({ query: null, principalId: "owner", useConversationDeepLink });
});

test("the dock preserves a synchronous MCP tool caller's result", () => {
  const receipt = { delivered: true };
  const mcpUiToolCaller = vi.fn(() => receipt);
  const { result } = renderHook(() => useAssistantDockState({ ...input, hooks: {
    ...input.hooks,
    useDockRendererRegistry: (required, optional) => ({
      ...input.hooks.useDockRendererRegistry(required, optional), mcpUiToolCaller,
    }),
  } }));
  const call = { name: "answer", arguments: { choice: "yes" } };
  expect(result.current.mcpUiToolCaller(call)).toBe(receipt);
  expect(mcpUiToolCaller).toHaveBeenCalledExactlyOnceWith(call);
});

const order: string[] = [];
const config: ExecutionConfig = { mode: "byok", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
const chats = {
  conversations: [], activeId: null, paneKey: "new", initialMessages: [], select: vi.fn(),
  create: vi.fn(async () => {}), remove: vi.fn(async () => {}), rename: vi.fn(async () => {}), onMessagesChange: vi.fn(),
  ensureConversationId: vi.fn(async () => { order.push("adopt"); return "conversation"; }),
  persistUserTurn: vi.fn(async () => { order.push("persist"); }),
};
const runtimeAccess = { listAgents: async () => [], rescanAgents: async () => [], daemonOnline: async () => true };
const useConversationDeepLink = vi.fn();
const input: Parameters<typeof useAssistantDockState>[0] = {
  props: { query: null, principalId: "owner", useConversationDeepLink }, kit: { ChatPane: () => null },
  hooks: {
    useDockRendererRegistry: () => ({ registry: { register: () => () => {}, get: () => undefined, slot: () => "slot", hasTerminalNotice: () => false, clear: vi.fn() }, mcpUiToolCaller: async () => ({}) }),
    useAdminBrowserAgentSettings: () => ({ enabled: true }),
    useChrome: () => ({ locale: "en", t: ({ key }) => key, chatI18n: { locale: "en", t: key => key } }),
    useConfirmRequest: () => ({ confirm: vi.fn(async () => true), dialog: { open: false, title: "", body: "", confirmLabel: "", onConfirm: vi.fn(), onCancel: vi.fn() } }),
    useChatDisplayPreferences: () => ({ preferences: { toolCalls: "show", showUsageLine: true, showThinking: true }, update: vi.fn(), saveFailed: false }),
    useChatAgentPlugins: () => ({ mode: "off", update: vi.fn(), saveFailed: false }),
    useAssistantRuntimePreferences: () => ({ preferences: { preferSubagents: true, useClaudeInChrome: false, replyLength: "normal" }, update: vi.fn(), saveFailed: false }),
    useChatSettingsDialog: () => ({ open: false, show: vi.fn(), close: vi.fn() }),
    useDockAgentPermissions: () => ({ enabled: false, canEdit: false, capabilities: [], onChange: vi.fn(), onMoreSettings: undefined, nativeToolPolicy: undefined }),
    useExecutionConfig: () => ({ executionConfig: config, executionConfigRef: { current: config }, setExecutionConfig: vi.fn(), handleExecutionModeChange: vi.fn(), hasStoredAdminKey: false, configLoaded: true }),
    useDockExecutionPolicy: ({ controller }) => ({ ...controller, visibility: "available", note: null, runtimeAccess: value => value, agents: ({ agents }) => agents, selectionChange: ({ change }) => change }),
    usePrewarm: () => null,
    useByokRuntimeSeam: ({ override, input }) => override?.(input) ?? { byokRuntime: { model: "", models: [] }, handleByokModelChange: vi.fn() },
    useLocalCliSelectionSeam: () => ({ localCliSelection: { agentId: "agent" }, handleLocalCliSelectionChange: vi.fn() }),
    useChatsSeam: () => { order.push("chats"); return chats; },
    useAssistantTransportSeam,
    useAssistantTransport: ({ ensureConversationId, persistUserTurn }) => {
      order.push("transport");
      return { async startRun() {
        const id = await ensureConversationId!();
        await persistUserTurn!(id!, { id: "turn", role: "user", content: "hello", createdAt: 1 });
        order.push("dispatch");
        return { runId: "run" };
      }, reattachRun: async () => {}, fetchRunStatus: async () => null, stopRun: async () => {} };
    },
    useAttachmentUploaderSeam: () => async () => [], useAttachmentValidatorSeam: () => async () => [],
    useSkillInstall: () => ({ pending: null, busy: false, error: null, cancel: vi.fn(), confirm: vi.fn(), proposeFiles: vi.fn(async () => {}), fail: vi.fn() }),
    useSkillUploader: ({ uploadAttachments }) => uploadAttachments,
    useRuntimeAccess: () => runtimeAccess, useAgentsPlaceholder: () => undefined,
    useSelectedAgentAuthWarning: ({ runtimeAccess }) => ({ warning: null, runtimeAccess }),
    useComposerCapabilitiesSeam: () => ({ composerCapabilities: { groups: [], byItemId: new Map(), byPluginRefId: new Map() } }),
    usePins: () => ({ selectedPluginRefIds: [], addPluginRef: vi.fn(), removePluginRef: vi.fn() }),
    useSelectedSkills: () => ({ selectedSkills: [], addSkill: vi.fn(), removeSkill: vi.fn(), chips: [], skillOnlyPrompt: "" }),
    useComposerDiscoveryDraft: () => ({ rootRef: { current: null }, captureDraft: vi.fn(), readDraft: () => "", groups: [], draftBlank: true, refreshDraft: vi.fn() }),
    useComposerSendStopGuard: () => vi.fn(), useDiscoverySelect: () => async () => {}, useChips: () => [],
    useComposerVoiceInput: () => ({ composerHandle: { current: null }, insertTranscript: vi.fn() }),
    useAssistantPromptRequests: vi.fn(), useSkillOnlySend: () => ({ canSendSkills: false, sendSkills: vi.fn() }),
    useDropBridge: () => ({ notice: null, dismiss: vi.fn(), retry: vi.fn(), handleDropCapture: vi.fn(), insertFolderPath: vi.fn(), showPathHint: vi.fn() }),
    useNativeFolderPicker: () => ({ available: false, picking: false, pickFolder: vi.fn() }),
    useMessages: () => vi.fn(), useContext: () => () => ({ frontendTabId: "tab" }),
    useAgentFailureSurface: ({ transport, runtimeAccess, initialMessages }) => ({ transport, runtimeAccess, initialMessages, actions: { agents: [], switchAgent: vi.fn() } }),
    useAssistantEmptyState: ({ onMessagesChange }) => ({ empty: true, handleMessagesChange: onMessagesChange }),
    useConversationRefreshSignal: () => undefined,
  },
  deps: {
    visibleAssistantRuntimePreferences, resolveSkillsAvailable,
    agUiApprovals: { answersExchange: () => false, answer: async () => false },
    translateMedia: ({ key }) => key, legacyManifestNames: ["legacy.json"],
    createExecutionPort: () => ({ detectLocalAgents: async () => [] }), selectedAgentWarning: () => null,
    nativeFolderPickerDeps: { probe: async () => ({}), pick: async () => ({ path: null }), isDialogAlreadyOpen: () => false },
    selectedLocalCliReasoning: () => "", MESSAGE_CHANGE_DEPS: { isTerminalRunStatus: () => false }, publishMessages: vi.fn(), publishSettingsRefresh: vi.fn(), publishContentRefresh: vi.fn(), resolveAssistantConversationTitle: ({ fallback }) => fallback,
    defaultAssistantChatsPort: { loadMessages: async () => [] },
    lookupOwnedConversation: async () => true, replaceBrowserQuery: vi.fn(), assistantTitleKey: "Host assistant",
  },
};

const paneInput: Parameters<typeof bindDockChatPane>[0] = {
    kit: { FailureSurfaceProvider: FailureSurfaceContext.Provider, DockLeadingAccessory, FolderPathButton, JiniChatProvider: ({ children }) => <>{children}</>, ChatSettingsDialog: () => null, ConversationTitle: () => null,
      DockCleanupHeader: () => null, ChatCleanupPanel: () => null, ChatCleanupSelectionActions: () => null, SkillInstallConfirmation: () => null, ConfirmDialog: () => null,
      PushToTalkMicButton: () => null, chat: { useT: () => key => key } },
    hooks: { useDockChatCleanup: vi.fn(), useWiredAssistantSubagentsSettings: vi.fn() },
    deps: { dockSettingsMenuSections, toolCallOptions: CHAT_TOOL_CALL_OPTIONS, replyLengthOptions: REPLY_LENGTH_OPTIONS, chatPaneDisplayProps, createAdminTypedAnswerPoster: () => Object.assign(async () => "not-pending" as const, { toolName: "ask" }),
      createMidRunMessagePoster: () => async () => "not-running", fetch, baseUrl: "", onSecretRedacted: vi.fn(), subscribeToAdminPageSurfaces: () => () => {},
      translateAiAssistant: ({ key }) => key, skillInstallConfirmationHost: { hooks: { useSkillInstallConfirmation: () => ({ dialogRef: { current: null }, onDialogClick: vi.fn(), source: "files", onConfirm: vi.fn() }) }, failureHost: { ApiError: Error, describeApiError: ({ fallback }) => fallback, redactionOptions: {} }, classNames: { dialogBackdrop: "backdrop", dialog: "dialog", noticeError: "error", editorActions: "actions", buttonPrimary: "primary", buttonSecondary: "secondary", buttonDanger: "danger" } },
      voiceInputEnabled: false, isDesktopAdmin: () => false,
      hasUsableAdminKey: () => false, assistantTitleKey: "Host assistant", folderWindowNoteKey: "Folder window opened on the host",
      localCliDataAttribute: "data-host-local-cli" },
  };

beforeEach(() => { order.length = 0; vi.clearAllMocks(); });
afterEach(cleanup);

test.each([false, true])("the injected transport seam preserves override=%s and daemon-start feedback", (override) => {
  const seam = vi.fn(useAssistantTransportSeam);
  const useTransport = vi.fn(input.hooks.useAssistantTransport);
  const useDefaultTransport = vi.fn(input.hooks.useAssistantTransport);
  const useBound = bindAssistantDockState({ ...input, hooks: { ...input.hooks,
    useAssistantTransportSeam: seam, useAssistantTransport: override ? useDefaultTransport : useTransport,
  } });
  const { result } = renderHook(() => useBound({ ...input.props, ...(override ? { useAssistantTransport: useTransport } : {}) }));
  expect(seam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    executionConfigRef: result.current.executionConfigRef, ensureConversationId: chats.ensureConversationId,
    readExecutionConfigForSend: result.current.readExecutionConfigForSend,
    readLocalCliSelectionForSend: result.current.readLocalCliSelectionForSend, persistUserTurn: expect.any(Function),
  }), { useTransport });
  expect(useDefaultTransport).not.toHaveBeenCalled();
  act(() => useTransport.mock.calls[0]![0].onDaemonStartingChange!({ starting: true }));
  expect(result.current.daemonStarting).toBe(true);
  act(() => useTransport.mock.calls.at(-1)![0].onDaemonStartingChange!({ starting: false }));
  expect(result.current.daemonStarting).toBe(false);
});

test("the dock uses the injected runtime visibility and skill availability rules", () => {
  const visible = vi.fn(visibleAssistantRuntimePreferences).mockReturnValue({ preferSubagents: true, useClaudeInChrome: true, replyLength: false });
  const available = vi.fn(resolveSkillsAvailable).mockReturnValue(false);
  const useDiscoverySelect = vi.fn(input.hooks.useDiscoverySelect);
  const { result } = renderHook(() => useAssistantDockState({ ...input,
    hooks: { ...input.hooks, useDiscoverySelect },
    deps: { ...input.deps, visibleAssistantRuntimePreferences: visible, resolveSkillsAvailable: available },
  }));
  expect(visible).toHaveBeenCalledExactlyOnceWith({ agent: undefined });
  expect(result.current.runtime.visible).toEqual({ preferSubagents: true, useClaudeInChrome: true, replyLength: false });
  expect(available).toHaveBeenCalledExactlyOnceWith({ executionMode: "byok", agents: undefined, selectedAgentId: "agent" });
  expect(useDiscoverySelect).toHaveBeenCalledWith(expect.objectContaining({ skillsAvailable: false }));
});

test("the pane uses the supplied failure provider, settings choices, accessories and display helper", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const dock = result.current;
  const provider = vi.fn((props: Parameters<typeof FailureSurfaceContext.Provider>[0]) => <FailureSurfaceContext.Provider {...props} />);
  const sections = vi.fn(dockSettingsMenuSections);
  const display = vi.fn(chatPaneDisplayProps);
  const leading = vi.fn(() => <p>leading</p>);
  const header = vi.fn((_props: ComponentProps<typeof paneInput.kit.DockCleanupHeader>) => null);
  const dialog = vi.fn((_props: ComponentProps<typeof paneInput.kit.ChatSettingsDialog>) => null);
  const toolCallOptions = CHAT_TOOL_CALL_OPTIONS.slice(0, 1);
  const replyLengthOptions = REPLY_LENGTH_OPTIONS.slice(0, 1);
  const PaneView = bindDockChatPane({ ...paneInput,
    kit: { ...paneInput.kit, FailureSurfaceProvider: provider, DockLeadingAccessory: leading, DockCleanupHeader: header, ChatSettingsDialog: dialog },
    deps: { ...paneInput.deps, dockSettingsMenuSections: sections, toolCallOptions, replyLengthOptions, chatPaneDisplayProps: display },
  });
  const pane = vi.fn((props: ComponentProps<typeof dock.ChatPaneView>) => {
    expect(useContext(FailureSurfaceContext)).toBe(dock.failureSurface.actions);
    return <>{props.header}{props.leadingAccessory}<p>{props.toolCallDisplay}</p></>;
  });
  render(<PaneView dock={{ ...dock, ChatPaneView: pane }} />);
  expect(provider.mock.calls[0]![0].value).toBe(dock.failureSurface.actions);
  expect(sections).toHaveBeenCalledExactlyOnceWith({ t: expect.any(Function), toolCallOptions, replyLengthOptions }, { display: dock.chatDisplay, agentPlugins: dock.agentPlugins });
  expect(header.mock.calls[0]![0]).toEqual(expect.objectContaining({ toolCallOptions, replyLengthOptions }));
  expect(dialog.mock.calls[0]![0].displaySections).toBe(sections.mock.results[0]!.value);
  expect(display).toHaveBeenCalledExactlyOnceWith({ preferences: dock.chatDisplay.preferences });
  expect(screen.getByText("leading")).toBeTruthy();
  expect(screen.getByText("show")).toBeTruthy();
});

test("the footer uses the injected folder button with its translator before voice", () => {
  const useT = () => (key: string) => `chat:${key}`;
  const folder = vi.fn(({ useTHook, onPick, picking }: Parameters<typeof FolderPathButton>[0]) =>
    <button disabled={picking} onClick={onPick}>{useTHook()("Choose a folder")}</button>);
  const folderPicker = { available: true, picking: false, pickFolder: vi.fn() };
  const kit = { FolderPathButton: folder, chat: { useT } };
  const view = render(composerFooterLeading({ folderPicker, voice: <button>voice</button>, kit }));
  expect(folder.mock.calls[0]![0]).toEqual({ picking: false, onPick: folderPicker.pickFolder, useTHook: useT });
  expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["chat:Choose a folder", "voice"]);
  screen.getByRole("button", { name: "chat:Choose a folder" }).click();
  expect(folderPicker.pickFolder).toHaveBeenCalledOnce();
  view.rerender(<>{composerFooterLeading({ folderPicker: { ...folderPicker, available: false }, voice: <button>voice</button>, kit })}</>);
  expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["voice"]);
});

test("first-turn adoption and durability precede dispatch and deep links share the chats controller", async () => {
  const useStateHook = bindAssistantDockState(input);
  const { result } = renderHook(() => useStateHook(input.props));
  expect(order).toEqual(["chats", "transport"]);
  expect(useConversationDeepLink).toHaveBeenCalledWith(expect.objectContaining({ chats }));
  await act(async () => { await result.current.transport.startRun({ history: [], signal: new AbortController().signal }, { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() }); });
  expect(order).toEqual(["chats", "transport", "adopt", "persist", "dispatch"]);
  expect(chats.persistUserTurn).toHaveBeenCalledWith({ conversationId: "conversation", message: expect.objectContaining({ id: "turn" }) });
});

test("a conversation switch remounts the pane while adopting an id keeps its transcript", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const mounts = vi.fn();
  const unmounts = vi.fn();
  function Pane() {
    const [transcript] = useState(result.current.chats.initialMessages);
    useEffect(() => { mounts(transcript); return () => { unmounts(); }; }, []);
    return <p>pane</p>;
  }
  const dock = { ...result.current, ChatPaneView: Pane };
  const PaneView = bindDockChatPane(paneInput);
  const view = render(<PaneView dock={dock} />);
  view.rerender(<PaneView dock={{ ...dock, chats: { ...dock.chats, activeId: "adopted" } }} />);
  expect(mounts).toHaveBeenCalledTimes(1);
  view.rerender(<PaneView dock={{ ...dock, chats: { ...dock.chats, activeId: "other", paneKey: "other" } }} />);
  expect(mounts).toHaveBeenCalledTimes(2);
  expect(unmounts).toHaveBeenCalledTimes(1);
});

test("an open header menu and its focus outlive the pane rebuild that loads a saved chat", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const mounts = vi.fn();
  function Pane({ header }: ComponentProps<typeof result.current.ChatPaneView>) {
    useEffect(() => { mounts(); }, []);
    return <section className="jini-chat-pane">{header}</section>;
  }
  function Header() {
    const [open, setOpen] = useState(false);
    return <button aria-expanded={open} onClick={() => setOpen(true)}>Chat settings</button>;
  }
  const dock = { ...result.current, ChatPaneView: Pane };
  const PaneView = bindDockChatPane({ ...paneInput, kit: { ...paneInput.kit, DockCleanupHeader: Header } });
  const view = render(<PaneView dock={dock} />);
  const trigger = screen.getByRole("button", { name: "Chat settings" });
  const selector = ".jini-chat-pane > .jini-chat-pane__header[data-jini-chat-header]";
  expect(view.container.querySelector(selector)).toContainElement(trigger);
  act(() => { trigger.focus(); trigger.click(); });
  view.rerender(<PaneView dock={{ ...dock, chats: { ...dock.chats, activeId: "saved", paneKey: "saved" } }} />);
  expect(mounts).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Chat settings" })).toBe(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.closest("section")).not.toBeNull();
  expect(view.container.querySelector(selector)).toContainElement(trigger);
  expect(document.activeElement).toBe(trigger);
});

test("StrictMode moves the kept header once per rebuild, so a half-typed rename is not saved", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const saved = vi.fn();
  const dock = { ...result.current, ChatPaneView: ({ header }: ComponentProps<typeof result.current.ChatPaneView>) => <section>{header}</section> };
  const PaneView = bindDockChatPane({ ...paneInput,
    kit: { ...paneInput.kit, DockCleanupHeader: () => <input aria-label="Chat title" onBlur={event => saved(event.target.value)} /> },
  });
  const view = render(<StrictMode><PaneView dock={dock} /></StrictMode>);
  const title = screen.getByRole<HTMLInputElement>("textbox", { name: "Chat title" });
  act(() => title.focus());
  fireEvent.change(title, { target: { value: "half typed" } });
  // jsdom fires no blur when a focused field moves, so count the moves themselves.
  const host = title.closest("section")!.firstElementChild!.firstElementChild!;
  const appendChild = vi.spyOn(Node.prototype, "appendChild");
  view.rerender(<StrictMode><PaneView dock={{ ...dock, chats: { ...dock.chats, activeId: "saved", paneKey: "saved" } }} /></StrictMode>);
  expect(appendChild.mock.calls.filter(([node]) => node === host)).toHaveLength(1);
  appendChild.mockRestore();
  expect(document.activeElement).toBe(title);
  expect(title.value).toBe("half typed");
  expect(saved).not.toHaveBeenCalled();
});

test("a scrolled list in the kept header keeps its position when the pane is rebuilt", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const dock = { ...result.current, ChatPaneView: ({ header }: ComponentProps<typeof result.current.ChatPaneView>) => <section>{header}</section> };
  const PaneView = bindDockChatPane({ ...paneInput, kit: { ...paneInput.kit, DockCleanupHeader: () => <ul aria-label="Saved chats"><li>one</li></ul> } });
  const view = render(<PaneView dock={dock} />);
  const list = screen.getByRole("list", { name: "Saved chats" });
  list.scrollTop = 428;
  const host = list.closest("section")!.firstElementChild!.firstElementChild!;
  // jsdom keeps scroll across a move; a browser resets it.
  const append = Node.prototype.appendChild;
  const appendChild = vi.spyOn(Node.prototype, "appendChild").mockImplementation(function <T extends Node>(this: Node, node: T): T {
    if (node === (host as Node)) list.scrollTop = 0;
    return append.call(this, node) as T;
  });
  view.rerender(<PaneView dock={{ ...dock, chats: { ...dock.chats, activeId: "saved", paneKey: "saved" } }} />);
  appendChild.mockRestore();
  expect(list.scrollTop).toBe(428);
});

test("execution binding forwards persisted mode changes with host failure copy and override ports and hooks", () => {
  const initialConfig = input.hooks.useExecutionConfig({}).executionConfig;
  const next = { ...initialConfig, mode: "local-cli" as const };
  const write = { previous: initialConfig, next };
  const persistWrite = vi.fn(async () => true);
  const port = { loadConfig: async () => initialConfig, loadCredential: async () => ({ isSet: false }), now: () => 1 };
  const useLedgerHook = vi.fn((_required: Parameters<Parameters<typeof bindExecutionConfig>[0]["hooks"]["useLedgerHook"]>[0]) => ({ ...input.hooks.useExecutionConfig({}), readExecutionConfigForSend: async () => initialConfig }));
  const useBound = bindExecutionConfig({ hooks: {
    useBootScopeHook: () => ({ queryScope: "owner", principalId: "owner", checking: false }),
    useCachedLoaderHook: () => ({ load: async () => { throw new Error("unused loader"); }, peek: () => undefined, replace: vi.fn() }),
    useInvalidateHook: () => vi.fn(), useLedgerHook: () => { throw new Error("the selected ledger override must run"); }, useStoredKeyHook: () => false,
  }, deps: { port, initialConfig, namespace: "execution", applyChange: () => write,
    retry: ({ load }) => load(), onConfigLoadFailure: vi.fn(), onStoredKeyLoadFailure: vi.fn(), persistWrite,
    modeFailureLog: "mode save failed", refresh: { window, document, subscribeToSettingsRefresh: () => () => {}, EXECUTION_NAMESPACE: "execution" },
  } });
  const overridePort = { ...port, now: () => 2 };
  const { result } = renderHook(() => useBound({}, { port: overridePort, useLedger: useLedgerHook }));
  act(() => result.current.handleExecutionModeChange("local"));
  expect(useLedgerHook.mock.calls[0]?.[0].io.current).toBe(overridePort);
  expect(persistWrite).toHaveBeenCalledWith({ write, failureLog: "mode save failed" });
});

const localCliConfig: ExecutionConfig = { ...config, mode: "local-cli" };
const useLocalCliExecution: typeof input.hooks.useExecutionConfig = (required) => ({ ...input.hooks.useExecutionConfig(required), executionConfig: localCliConfig, executionConfigRef: { current: localCliConfig } });

test("in Local CLI mode the runtime switches follow the selected agent in the picker's placeholder list", () => {
  const visible = vi.fn(visibleAssistantRuntimePreferences);
  const selected = { id: "agent", name: "Agent", supportsSubagents: true, supportsClaudeInChrome: false };
  const placeholder = [{ id: "other", name: "Other", supportsSubagents: false, supportsClaudeInChrome: true }, selected];
  const { result } = renderHook(() => useAssistantDockState({ ...input,
    hooks: { ...input.hooks, useExecutionConfig: useLocalCliExecution, useAgentsPlaceholder: () => placeholder },
    deps: { ...input.deps, visibleAssistantRuntimePreferences: visible },
  }));
  expect(visible).toHaveBeenCalledWith({ agent: selected });
  expect(result.current.runtime.visible).toEqual({ preferSubagents: true, useClaudeInChrome: false, replyLength: true });
});

test("in Local CLI mode, before the placeholder list exists, no agent-specific switch is shown", () => {
  const visible = vi.fn(visibleAssistantRuntimePreferences);
  const { result } = renderHook(() => useAssistantDockState({ ...input,
    hooks: { ...input.hooks, useExecutionConfig: useLocalCliExecution, useAgentsPlaceholder: () => undefined },
    deps: { ...input.deps, visibleAssistantRuntimePreferences: visible },
  }));
  expect(visible).toHaveBeenCalledWith({ agent: undefined });
  expect(result.current.runtime.visible).toEqual({ preferSubagents: false, useClaudeInChrome: false, replyLength: true });
});

test("agent permissions translate through the dock's chrome translator and open the chat settings dialog", () => {
  const show = vi.fn();
  const useDockAgentPermissions = vi.fn(input.hooks.useDockAgentPermissions);
  renderHook(() => useAssistantDockState({ ...input, hooks: { ...input.hooks, useDockAgentPermissions,
    useChrome: () => ({ locale: "en", t: ({ key }) => `tr:${key}`, chatI18n: { locale: "en", t: key => key } }),
    useChatSettingsDialog: () => ({ open: false, show, close: vi.fn() }),
  } }));
  const permissionsInput = useDockAgentPermissions.mock.calls[0]![0];
  expect(permissionsInput.t("Allow file edits")).toBe("tr:Allow file edits");
  expect(permissionsInput.openSettings).toBe(show);
});

test("message changes publish the latest messages to the injected bus", () => {
  const publishMessages = vi.fn();
  const useMessages = vi.fn(input.hooks.useMessages);
  renderHook(() => useAssistantDockState({ ...input, hooks: { ...input.hooks, useMessages }, deps: { ...input.deps, publishMessages } }));
  const messages = [{ id: "m1", role: "assistant" as const, content: "done" }];
  useMessages.mock.calls[0]![0].publishMessages(messages);
  expect(publishMessages).toHaveBeenCalledExactlyOnceWith(messages);
});

test("without a principal or deep-link ports the deep link gets an empty principal, the host defaults and inert notify/openDock", () => {
  const deepLink = vi.fn();
  renderHook(() => useAssistantDockState({ ...input, props: { query: null, useConversationDeepLink: deepLink } }));
  const linkInput = deepLink.mock.calls[0]![0];
  expect(linkInput.principalId).toBe("");
  expect(linkInput.lookupConversation).toBe(input.deps.lookupOwnedConversation);
  expect(linkInput.replaceQuery).toBe(input.deps.replaceBrowserQuery);
  expect(linkInput.notify({ key: "This conversation is no longer available." })).toBeUndefined();
  expect(linkInput.openDock()).toBeUndefined();
});

test("supplied deep-link ports replace every host default", () => {
  const deepLink = vi.fn();
  const ports = { lookupConversation: vi.fn(async () => false), replaceQuery: vi.fn(), notify: vi.fn(), openDock: vi.fn() };
  renderHook(() => useAssistantDockState({ ...input, props: { query: null, conversationQueryKey: "thread", principalId: "owner", useConversationDeepLink: deepLink, deepLinkPorts: ports } }));
  expect(deepLink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ principalId: "owner", queryKey: "thread", ...ports }));
});

test("the dock forwards behavior settings and uses Stop only on an enabled close", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const stopRun = vi.fn();
  const dock = {
    ...result.current,
    ChatPaneView: ({ header }: KitChatPaneProps) => <>{header}</>,
    voiceInput: { insertTranscript: vi.fn(), composerHandle: { current: { stopRun, insertText: vi.fn(), addFolders: vi.fn() } } },
  };
  const header = vi.fn((_props: ComponentProps<typeof paneInput.kit.DockCleanupHeader>) => null);
  const dialog = vi.fn((_props: ComponentProps<typeof paneInput.kit.ChatSettingsDialog>) => null);
  const Pane = bindDockChatPane({ ...paneInput, kit: { ...paneInput.kit, DockCleanupHeader: header, ChatSettingsDialog: dialog } });
  const Dock = bindAssistantDock({ hooks: { useAssistantDockStateHook: () => dock }, kit: { DockChatPane: Pane } });
  const open = new URLSearchParams();
  const useConversationDeepLink = vi.fn();
  const onChange = vi.fn();
  const behaviorSettings = {
    agentHandle: "chat-settings",
    stopOnExit: { onChange },
    multipleAgents: { on: true, onChange },
    memory: { on: false, busy: true, error: null, onChange },
  } satisfies NonNullable<ComponentProps<typeof Dock>["behaviorSettings"]>;
  const { rerender } = render(<Dock query={open} useConversationDeepLink={useConversationDeepLink} behaviorSettings={behaviorSettings} />);
  expect(dialog.mock.calls[0]![0]).toEqual(expect.objectContaining(behaviorSettings));
  expect(header.mock.calls[0]![0].hideSubagentsIndicator).toBe(true);
  rerender(<Dock query={null} useConversationDeepLink={useConversationDeepLink} behaviorSettings={behaviorSettings} />);
  expect(stopRun).not.toHaveBeenCalled();

  const enabled = { ...behaviorSettings, stopOnExit: { on: true, onChange } };
  rerender(<Dock query={null} useConversationDeepLink={useConversationDeepLink} behaviorSettings={enabled} />);
  rerender(<Dock query={open} useConversationDeepLink={useConversationDeepLink} behaviorSettings={enabled} />);
  expect(stopRun).not.toHaveBeenCalled();
  rerender(<Dock query={null} useConversationDeepLink={useConversationDeepLink} behaviorSettings={enabled} />);
  expect(stopRun).toHaveBeenCalledOnce();
});

test("the pane hands the existing subagents capability to settings and hides its header indicator", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const header = vi.fn((_props: ComponentProps<typeof paneInput.kit.DockCleanupHeader>) => null);
  const dialog = vi.fn((_props: ComponentProps<typeof paneInput.kit.ChatSettingsDialog>) => null);
  const Pane = bindDockChatPane({ ...paneInput, kit: { ...paneInput.kit, DockCleanupHeader: header, ChatSettingsDialog: dialog } });
  const capabilities = [{ key: "subagents", label: "Use subagents", description: "Split work up.", enabled: false }];
  const dock = {
    ...result.current,
    ChatPaneView: ({ header }: KitChatPaneProps) => <>{header}</>,
    agentPermissions: { ...result.current.agentPermissions, capabilities },
  };
  render(<Pane dock={dock} />);
  expect(dialog.mock.calls[0]![0].permissions.capabilities).toEqual(capabilities);
  expect(header.mock.calls[0]![0].hideSubagentsIndicator).toBe(true);
});

test("the pane shows a translated page-activation error and gives the settings dialog the dock translator", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const dialog = vi.fn((_props: ComponentProps<typeof paneInput.kit.ChatSettingsDialog>) => null);
  const PaneView = bindDockChatPane({ ...paneInput, kit: { ...paneInput.kit, ChatSettingsDialog: dialog } });
  render(<PaneView dock={{ ...result.current, ChatPaneView: () => null, pageActivationError: "The page could not start", t: ({ key }) => `tr:${key}` }} />);
  expect(screen.getByRole("alert").textContent).toBe("tr:The page could not start");
  const dialogT = dialog.mock.calls[0]![0].t;
  expect(dialogT).toBeTypeOf("function");
  expect(dialogT?.("Close")).toBe("tr:Close");
});

test("only passes known optional pane state and only warns web users about an open host folder dialog", () => {
  expect(optionalChatPaneProps({ agents: undefined, conversationId: null, refreshSignal: undefined, composerHistoryScope: undefined })).toStrictEqual({});
  const agents = [{ id: "cli", name: "CLI" }];
  const refreshSignal = { loadMessages: async () => [], visibility: Object.assign(new EventTarget(), { visibilityState: "visible" }), focus: new EventTarget() };
  expect(optionalChatPaneProps({ agents, conversationId: "chat-7", refreshSignal, composerHistoryScope: "principal-7" })).toStrictEqual({
    agents, conversationId: "chat-7", refreshSignal, composerHistoryScope: "principal-7",
  });
  expect(voiceFooterAccessory({ enabled: false, onTranscript: vi.fn(), kit: paneInput.kit })).toBeUndefined();
  const isDesktopAdmin = vi.fn(() => false);
  const deps = { isDesktopAdmin };
  expect(folderWindowOpenElsewhere({ picking: true, deps })).toBe(true);
  expect(folderWindowOpenElsewhere({ picking: false, deps })).toBe(false);
  isDesktopAdmin.mockClear();
  expect(folderWindowOpenElsewhere({ picking: true, deps }, { desktop: true })).toBe(false);
  expect(isDesktopAdmin).not.toHaveBeenCalled();
});

test("shows translated startup feedback only while starting and projects a stored credential into BYOK availability", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const dock = result.current;
  const View = bindDockChatPane({ ...paneInput, deps: { ...paneInput.deps, hasUsableAdminKey: ({ stored }) => stored?.isSet === true } });
  function ChatPaneView({ sendingLabel, executionMode, apiModeAvailable }: ComponentProps<typeof dock.ChatPaneView>) {
    return <output aria-label="Runtime status">{executionMode}/{apiModeAvailable ? "configured" : "missing"}/{sendingLabel ?? "ready"}</output>;
  }
  const starting = { ...dock, ChatPaneView, daemonStarting: true, t: ({ key }: { key: string }) => `host:${key}`, hasStoredAdminKey: true };
  const { rerender } = render(<View dock={starting} />);
  expect(screen.getByLabelText("Runtime status").textContent).toBe("api/configured/host:Starting assistant…");
  rerender(<View dock={{ ...starting, daemonStarting: false, hasStoredAdminKey: null, executionConfig: { ...dock.executionConfig, mode: "local-cli" } }} />);
  expect(screen.getByLabelText("Runtime status").textContent).toBe("local/missing/ready");
});

test("bound execution config turns a dock mode pick into the stored mode and wires both refreshes to the settings bus", () => {
  const listeners: Array<(scope: readonly string[] | null) => void> = [];
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
  const subscribeToSettingsRefresh = vi.fn((listener: (scope: readonly string[] | null) => void) => {
    listeners.push(listener);
    const unsubscribe = vi.fn();
    unsubscribes.push(unsubscribe);
    return unsubscribe;
  });
  const localCli: ExecutionConfig = { ...config, mode: "local-cli" };
  const nexts: ExecutionConfig[] = [];
  const applyChange = vi.fn(({ change }: { change: (previous: ExecutionConfig) => ExecutionConfig }) => {
    const next = change(localCli);
    nexts.push(next);
    return next === localCli ? null : { previous: localCli, next };
  });
  const persistWrite = vi.fn(async () => true);
  const ledgerRevalidate = vi.fn();
  const keyRevalidate = vi.fn();
  const port = { loadConfig: async () => localCli, loadCredential: async () => ({ isSet: false }), now: () => 1 };
  const useBound = bindExecutionConfig({ hooks: {
    useBootScopeHook: () => ({ queryScope: "owner", principalId: "owner", checking: false }),
    useCachedLoaderHook: () => ({ load: async () => { throw new Error("unused loader"); }, peek: () => undefined, replace: vi.fn() }),
    useInvalidateHook: () => vi.fn(),
    useLedgerHook: ({ subscribeRefresh }) => {
      useEffect(() => subscribeRefresh({ revalidate: ledgerRevalidate }), [subscribeRefresh]);
      return { ...input.hooks.useExecutionConfig({}), executionConfig: localCli, readExecutionConfigForSend: async () => localCli };
    },
    useStoredKeyHook: ({ subscribeRefresh }) => {
      useEffect(() => subscribeRefresh({ revalidate: keyRevalidate }), [subscribeRefresh]);
      return true;
    },
  }, deps: { port, initialConfig: localCli, namespace: "execution", applyChange,
    retry: ({ load }) => load(), onConfigLoadFailure: vi.fn(), onStoredKeyLoadFailure: vi.fn(), persistWrite,
    modeFailureLog: "mode save failed",
    refresh: { window, document, subscribeToSettingsRefresh, EXECUTION_NAMESPACE: "core.execution" },
  } });
  const { result, unmount } = renderHook(() => useBound({}));
  expect(result.current.hasStoredAdminKey).toBe(true);

  act(() => result.current.handleExecutionModeChange("local"));
  expect(nexts).toEqual([localCli]);
  expect(persistWrite).not.toHaveBeenCalled();
  act(() => result.current.handleExecutionModeChange("api"));
  expect(nexts[1]).toEqual({ ...localCli, mode: "byok" });
  expect(persistWrite.mock.calls).toEqual([[{ write: { previous: localCli, next: { ...localCli, mode: "byok" } }, failureLog: "mode save failed" }]]);

  expect(subscribeToSettingsRefresh).toHaveBeenCalledTimes(2);
  for (const listener of listeners) listener(["unrelated"]);
  expect(ledgerRevalidate).not.toHaveBeenCalled();
  expect(keyRevalidate).not.toHaveBeenCalled();
  for (const listener of listeners) listener(["core.execution"]);
  expect(ledgerRevalidate).toHaveBeenCalledOnce();
  expect(keyRevalidate).toHaveBeenCalledOnce();
  unmount();
  for (const unsubscribe of unsubscribes) expect(unsubscribe).toHaveBeenCalledOnce();
});

test("the composed dock forwards the message fork callback when supplied", () => {
  const Dock = bindAssistantDockShell({ state: input, pane: paneInput });
  const ChatPane = vi.fn((_props: KitChatPaneProps) => null);
  const onForkFromMessage = vi.fn();
  const { rerender } = render(<Dock {...input.props} ChatPane={ChatPane} onForkFromMessage={onForkFromMessage} />);
  expect(ChatPane.mock.lastCall?.[0].onForkFromMessage).toBe(onForkFromMessage);

  rerender(<Dock {...input.props} ChatPane={ChatPane} />);
  expect(ChatPane.mock.lastCall?.[0]).not.toHaveProperty("onForkFromMessage");
});

test.each([false, true])("the composed dock shares one cleanup between settings and switcher (binding overrides=%s)", (override) => {
  const chatCleanup = { listHooks: { useT: () => (key: string) => key, useConversationListView: vi.fn() }, open: false, selectedIds: [], select: vi.fn(), togglePin: vi.fn(), visibleConversations: vi.fn() };
  const useDockChatCleanup = vi.fn(() => chatCleanup);
  const defaultCleanup = vi.fn(() => chatCleanup);
  const useConfirmRequest = vi.fn(input.hooks.useConfirmRequest);
  const defaultConfirm = vi.fn(input.hooks.useConfirmRequest);
  const header = vi.fn((_props: ComponentProps<typeof paneInput.kit.DockCleanupHeader>) => null);
  const dialog = vi.fn((_props: ComponentProps<typeof paneInput.kit.ChatSettingsDialog>) => null);
  const panel = vi.fn((_props: ComponentProps<typeof paneInput.kit.ChatCleanupPanel>) => <p>broom</p>);
  const createAdminTypedAnswerPoster = vi.fn(paneInput.deps.createAdminTypedAnswerPoster);
  const createMidRunMessagePoster = vi.fn(paneInput.deps.createMidRunMessagePoster);
  const Dock = bindAssistantDockShell({
    state: { ...input, hooks: { ...input.hooks, useConfirmRequest: override ? defaultConfirm : useConfirmRequest } },
    pane: { ...paneInput, hooks: { ...paneInput.hooks, useDockChatCleanup: override ? defaultCleanup : useDockChatCleanup },
      kit: { ...paneInput.kit, DockCleanupHeader: header, ChatSettingsDialog: dialog, ChatCleanupPanel: panel },
      deps: { ...paneInput.deps, createAdminTypedAnswerPoster, createMidRunMessagePoster, baseUrl: "/host" } },
  }, override ? { state: { hooks: { useConfirmRequest } }, pane: { hooks: { useDockChatCleanup } } } : {});
  const ChatPane = vi.fn(({ header }: KitChatPaneProps) => <>{header}</>);
  const additionalSettingsMenuSections = [{ key: "host", items: [{ key: "host-action", label: "Host action" }] }];
  const handleByokReasoningChange = vi.fn();
  const byokRuntime = { model: "api-model", models: [], reasoning: { options: [{ id: "high", label: "High" }] } };
  render(<Dock {...input.props} ChatPane={ChatPane} additionalSettingsMenuSections={additionalSettingsMenuSections}
    useByokRuntime={() => ({ byokRuntime, handleByokModelChange: vi.fn(), handleByokReasoningChange })} />);
  expect(header.mock.calls[0]![0].additionalSettingsMenuSections).toBe(additionalSettingsMenuSections);
  expect(dialog.mock.calls[0]![0].displaySections?.map((section) => section.key)).not.toContain("host");
  const paneProps = ChatPane.mock.calls[0]![0];
  expect(paneProps.byokRuntime).toEqual(byokRuntime);
  paneProps.onByokReasoningChange?.("high");
  expect(handleByokReasoningChange.mock.calls).toEqual([["high"]]);
  expect(useConfirmRequest).toHaveBeenCalledOnce();
  expect(useDockChatCleanup).toHaveBeenCalledExactlyOnceWith({ t: header.mock.calls[0]![0].t, locale: "en", untitled: "Untitled" });
  expect(defaultConfirm).not.toHaveBeenCalled();
  expect(defaultCleanup).not.toHaveBeenCalled();
  expect(createAdminTypedAnswerPoster).toHaveBeenCalledExactlyOnceWith({ fetch: paneInput.deps.fetch });
  expect(createMidRunMessagePoster).toHaveBeenCalledExactlyOnceWith({ fetch: paneInput.deps.fetch, baseUrl: "/host" }, { onSecretRedacted: paneInput.deps.onSecretRedacted });
  expect(header.mock.calls[0]![0]).toEqual(expect.objectContaining({ chatCleanup, ChatCleanupSelectionActions: paneInput.kit.ChatCleanupSelectionActions }));
  expect(header.mock.calls[0]![0]).not.toHaveProperty("ChatCleanupPanel");
  render(<>{dialog.mock.calls[0]![0].displayExtra}</>);
  expect(screen.getByText("broom")).toBeTruthy();
  expect(panel.mock.calls[0]![0]).toEqual({ cleanup: chatCleanup, confirm: useConfirmRequest.mock.results[0]!.value.confirm });
});

test("composition retains the default message publisher and the component's execution hook override", () => {
  const { useMessages: _useMessages, ...hostHooks } = input.hooks;
  const defaultExecution = vi.fn(input.hooks.useExecutionConfig);
  const useExecutionConfig = vi.fn(input.hooks.useExecutionConfig);
  const Dock = bindAssistantDockShell({
    state: { ...input, hooks: { ...hostHooks, useExecutionConfig: defaultExecution } }, pane: paneInput,
  });
  let onMessagesChange: KitChatPaneProps["onMessagesChange"];
  const ChatPane = (props: KitChatPaneProps) => { onMessagesChange = props.onMessagesChange; return null; };
  render(<Dock {...input.props} ChatPane={ChatPane} useExecutionConfig={useExecutionConfig} />);
  expect(useExecutionConfig).toHaveBeenCalledOnce();
  expect(defaultExecution).not.toHaveBeenCalled();
  const messages: Parameters<NonNullable<typeof onMessagesChange>>[0] = [];
  expect(onMessagesChange).toBeTypeOf("function");
  act(() => onMessagesChange!(messages));
  expect(input.deps.publishMessages).toHaveBeenCalledExactlyOnceWith(messages);
  expect(chats.onMessagesChange).toHaveBeenCalledExactlyOnceWith({ messages });
});

test.each([false, true])("composition uses the host prewarm hook and voice policy (voice=%s)", (voiceInputEnabled) => {
  const usePrewarm = vi.fn(() => "Host page service unavailable");
  const PushToTalkMicButton = () => <button>Host microphone</button>;
  const ChatPane = ({ composerSlots }: KitChatPaneProps) => <>{composerSlots?.footerLeadingAccessory}</>;
  const Dock = bindAssistantDockShell({
    state: { ...input, hooks: { ...input.hooks, usePrewarm } },
    pane: { ...paneInput, kit: { ...paneInput.kit, PushToTalkMicButton }, deps: { ...paneInput.deps, voiceInputEnabled } },
  });
  render(<Dock {...input.props} ChatPane={ChatPane} />);
  expect(usePrewarm).toHaveBeenCalledExactlyOnceWith({ mode: "byok", configLoaded: true, agentBridge: null });
  expect(screen.getByRole("alert").textContent).toBe("Host page service unavailable");
  expect(screen.queryByRole("button", { name: "Host microphone" }) !== null).toBe(voiceInputEnabled);
});


test("a failed chat pane keeps dock controls visible and shows its recorded incident", () => {
  const { result } = renderHook(() => useAssistantDockState(input));
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-0000-0000-0000-0049"], iso: "2026-01-01T00:00:00Z" });
  const Pane = bindDockChatPane({ ...paneInput, kit: {
    ...paneInput.kit, ChatSettingsDialog: () => <button>Dock settings</button>,
  } });
  const ChatPaneView = () => { throw new Error("private dock canary"); };
  render(<AdminRecoveryProvider reporter={reporter}>
    <Pane dock={{ ...result.current, ChatPaneView }} />
  </AdminRecoveryProvider>, { onCaughtError: () => undefined });
  expect(screen.getByRole("button", { name: "Dock settings" })).toBeEnabled();
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("The assistant conversation could not open.");
  expect(alert).toHaveTextContent("ERR-0000-0000-0000-0049");
  expect(alert).not.toHaveTextContent("private dock canary");
  expect(reports.map(report => report.context.incidentId)).toEqual(["ERR-0000-0000-0000-0049"]);
});

test("the host can open API settings at its own mount point", () => {
  const onConfigureApi = vi.fn();
  const Dock = bindAssistantDockShell({ state: input, pane: paneInput }, { onConfigureApi });
  const ChatPane = vi.fn((_props: KitChatPaneProps) => null);
  render(<Dock {...input.props} ChatPane={ChatPane} />);
  expect(ChatPane.mock.lastCall?.[0].onConfigureApi).toBe(onConfigureApi);
});
