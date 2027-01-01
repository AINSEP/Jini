// @vitest-environment jsdom
import { render, screen } from "../../../../../__tests__/fetch-query-support.js";
import { AgentRuntimePicker, resolveChatPaneSelection } from "@jini-ai/chat/react";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { useLocalCliSelection } from "../local-cli-selection.hooks.js";

it("shows a normalization echo without persisting it", () => {
  const executionConfig: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: "agent" } };
  const persistWrite = vi.fn(async () => true);
  const applyChange = vi.fn(() => null);
  const input: Parameters<typeof useLocalCliSelection>[0] = { executionConfig, setExecutionConfig: vi.fn(), configLoaded: true, initialSelection: { agentId: "agent" }, readAgentsSnapshot: () => [{ id: "agent", name: "Agent" }], resolveChatPaneSelection: ({ requested }) => ({ ...requested, model: "default" }), readSavedSelection: () => ({ agentId: "agent" }), withSelection: ({ previous }) => previous, applyChange, persistWrite };
  const { result } = renderHook(() => useLocalCliSelection(input));
  act(() => result.current.handleLocalCliSelectionChange({ agentId: "agent", model: "default" }));
  expect(result.current.localCliSelection).toEqual({ agentId: "agent", model: "default" });
  expect(applyChange).not.toHaveBeenCalled();
  expect(persistWrite).not.toHaveBeenCalled();
});

it("keeps a new picker choice while its save is pending even after an older save succeeds", async () => {
  const base: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: "ledger" } };
  const savedAs = (agentId: string): ExecutionConfig => ({ ...base, localCli: { agentId } });
  const settled: ((saved: boolean) => void)[] = [];
  const persistWrite = vi.fn<Parameters<typeof useLocalCliSelection>[0]["persistWrite"]>(() =>
    new Promise(resolve => { settled.push(resolve); }));
  let current = base;
  const setExecutionConfig: Parameters<typeof useLocalCliSelection>[0]["setExecutionConfig"] = action => {
    current = typeof action === "function" ? action(current) : action;
  };
  const applyChange: Parameters<typeof useLocalCliSelection>[0]["applyChange"] = ({ change, setExecutionConfig: set }) => {
    const previous = current;
    const next = change(previous);
    if (next === previous) return null;
    set(next);
    return { previous, next };
  };
  // Injected ports are stable across renders, as the dock's module-level functions are: a fresh
  // `readSavedSelection` per render re-runs the sync effect every render and never settles.
  const stable: Omit<Parameters<typeof useLocalCliSelection>[0], "executionConfig"> = {
    setExecutionConfig, configLoaded: true, initialSelection: { agentId: "initial" }, readAgentsSnapshot: () => undefined,
    resolveChatPaneSelection: ({ requested }) => requested, readSavedSelection: ({ config }) => ({ agentId: config.localCli.agentId ?? "default" }),
    withSelection: ({ previous, selection }) => ({ ...previous, localCli: { agentId: selection.agentId } }), applyChange, persistWrite,
  };
  const { result, rerender } = renderHook((executionConfig: ExecutionConfig) => useLocalCliSelection({ executionConfig, ...stable }),
    { initialProps: base });
  expect(result.current.localCliSelection).toEqual({ agentId: "ledger" });
  act(() => result.current.handleLocalCliSelectionChange({ agentId: "first" }));
  act(() => result.current.handleLocalCliSelectionChange({ agentId: "second" }));
  expect(persistWrite.mock.calls).toEqual([[{ write: { previous: base, next: savedAs("first") } }]]);
  await act(async () => { settled[0]!(true); });
  expect(persistWrite.mock.calls).toEqual([
    [{ write: { previous: base, next: savedAs("first") } }],
    [{ write: { previous: savedAs("first"), next: savedAs("second") } }],
  ]);
  rerender(savedAs("older-server-view"));
  expect(result.current.localCliSelection).toEqual({ agentId: "second" });
  expect(result.current.readLocalCliSelectionForSend?.(savedAs("older-server-view"))).toEqual({ agentId: "second" });
  await act(async () => { settled[1]!(true); });
  rerender(savedAs("external"));
  expect(result.current.localCliSelection).toEqual({ agentId: "external" });
});

it("restores the saved CLI and model after consecutive failed picks", async () => {
  const executionConfig: ExecutionConfig = {
    mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" },
    localCli: { agentId: "saved", modelByAgentId: { saved: "saved-model" } },
  };
  const writes: ((saved: boolean) => void)[] = [];
  const persistWrite = vi.fn<Parameters<typeof useLocalCliSelection>[0]["persistWrite"]>(() =>
    new Promise(resolve => { writes.push(resolve); }));
  let current = executionConfig;
  const setExecutionConfig: Parameters<typeof useLocalCliSelection>[0]["setExecutionConfig"] = action => {
    current = typeof action === "function" ? action(current) : action;
  };
  const input: Parameters<typeof useLocalCliSelection>[0] = {
    executionConfig, setExecutionConfig, configLoaded: true, initialSelection: { agentId: "saved" },
    readAgentsSnapshot: () => undefined, resolveChatPaneSelection: ({ requested }) => requested,
    readSavedSelection: ({ config }) => ({ agentId: config.localCli.agentId ?? "default" }),
    withSelection: ({ previous, selection }) => ({ ...previous, localCli: { agentId: selection.agentId } }),
    applyChange: ({ change, setExecutionConfig: set }) => {
      const previous = current;
      const next = change(previous);
      set(next);
      return { previous, next };
    },
    persistWrite,
  };
  const { result } = renderHook(() => useLocalCliSelection(input));
  act(() => result.current.handleLocalCliSelectionChange({ agentId: "first" }));
  act(() => result.current.handleLocalCliSelectionChange({ agentId: "second" }));
  await act(async () => { writes[0]!(false); });
  expect(result.current.localCliSelection).toEqual({ agentId: "second" });
  expect(persistWrite.mock.calls[1]?.[0].write.previous.localCli).toEqual(executionConfig.localCli);
  current = { ...current, mode: "byok" };
  await act(async () => { writes[1]!(false); });
  expect(result.current.localCliSelection).toEqual({ agentId: "saved", model: "saved-model" });
  expect(current).toEqual({ ...executionConfig, mode: "byok" });
});

it("sends the shown normalization while the saved axes are unchanged, and the saved selection once they differ", () => {
  const configFor = (agentId: string): ExecutionConfig => ({ mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId } });
  const persistWrite = vi.fn(async () => true);
  const applyChange = vi.fn(() => null);
  const input: Parameters<typeof useLocalCliSelection>[0] = {
    executionConfig: configFor("agent"), setExecutionConfig: vi.fn(), configLoaded: true, initialSelection: { agentId: "agent" },
    readAgentsSnapshot: () => [{ id: "agent", name: "Agent" }], resolveChatPaneSelection: ({ requested }) => ({ ...requested, model: "default" }),
    readSavedSelection: ({ config }) => ({ agentId: config.localCli.agentId ?? "none" }), withSelection: ({ previous }) => previous, applyChange, persistWrite,
  };
  const { result } = renderHook(() => useLocalCliSelection(input));
  expect(result.current.readLocalCliSelectionForSend?.(configFor("agent"))).toEqual({ agentId: "agent" });
  act(() => result.current.handleLocalCliSelectionChange({ agentId: "agent", model: "default" }));
  expect(result.current.readLocalCliSelectionForSend?.(configFor("agent"))).toEqual({ agentId: "agent", model: "default" });
  expect(result.current.readLocalCliSelectionForSend?.(configFor("other"))).toEqual({ agentId: "other" });
  expect(persistWrite).not.toHaveBeenCalled();
});

it.each(["on mount", "after mount"])("shows the saved agent model %s without a probe", timing => {
  const agents = [{ id: "agent", name: "Agent", available: true,
    models: [{ id: "first", label: "First" }, { id: "saved", label: "Saved model" }] }];
  const config: ExecutionConfig = {
    mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" },
    localCli: { agentId: "agent", modelByAgentId: { agent: "saved" } },
  };
  const onRescan = vi.fn();
  const ports: Omit<Parameters<typeof useLocalCliSelection>[0], "executionConfig" | "configLoaded"> = {
    initialSelection: { agentId: "agent" }, readAgentsSnapshot: () => agents, resolveChatPaneSelection,
    readSavedSelection: ({ config }) => ({ agentId: config.localCli.agentId ?? "agent" }),
    setExecutionConfig: vi.fn(), withSelection: ({ previous }) => previous,
    applyChange: vi.fn(() => null), persistWrite: vi.fn(async () => true),
  };
  function Picker({ loaded }: { loaded: boolean }) {
    const picker = useLocalCliSelection({ ...ports, configLoaded: loaded,
      executionConfig: loaded ? config : { ...config, localCli: { agentId: "agent" } } });
    return <AgentRuntimePicker agents={agents} value={picker.localCliSelection}
      onChange={picker.handleLocalCliSelectionChange} onRescan={onRescan} />;
  }
  const view = render(<Picker loaded={timing === "on mount"} />);
  if (timing === "after mount") {
    expect(screen.queryByRole("button", { name: "Model: Saved model" })).toBeNull();
    view.rerender(<Picker loaded />);
  }
  // The flexible picker leaves clipping to CSS and retains the full accessible name.
  const button = screen.getByRole("button", { name: "Model: Saved model" });
  expect(button.textContent).toBe("Saved model");
  expect(screen.queryByRole("button", { name: "Model: First" })).toBeNull();
  expect(onRescan).not.toHaveBeenCalled();
  expect(ports.persistWrite).not.toHaveBeenCalled();
});
