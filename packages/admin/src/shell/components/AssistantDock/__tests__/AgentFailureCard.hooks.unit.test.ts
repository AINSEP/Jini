// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { isAbortError } from "@jini-ai/core/text";
import type { ChatPaneAgent, ChatTransport } from "../../../../react/kit.js";
import { useAgentFailureSurface } from "../AgentFailureCard.hooks.js";
import { createAgentsLoader } from "../hooks/agents-inventory.hooks.js";
import { useRuntimeAccess } from "../hooks/runtime-access.hooks.js";

it("a fresh dock read after restart replaces even an unexpired shared snapshot", async () => {
  const before = [{ id: "claude", name: "Claude", discoveryPending: true }];
  const after = [{ id: "claude", name: "Claude", discoveryPending: false }];
  let stored: ChatPaneAgent[] | undefined;
  const load = vi.fn(async (): Promise<ChatPaneAgent[]> => {
    const next = stored ? after : before;
    stored = next;
    return next;
  });
  const loader = createAgentsLoader({ clock: () => 1000, loader: {
    load, peek: () => stored, replace: ({ value }) => { stored = value; },
  } });
  const transport: ChatTransport = { async startRun() { return { runId: "r" }; }, async reattachRun() {},
    async stopRun() {}, async fetchRunStatus() { return null; } };
  const { result } = renderHook(() => {
    const runtimeAccess = useRuntimeAccess({ useLoader: () => loader, readDaemonOnline: async () => true,
      recordAgents: ({ agents }) => agents, rescanAgentsInto: async () => { throw new Error("unexpected rescan"); } });
    return useAgentFailureSurface({ runtimeAccess, transport, initialMessages: undefined, isAbortError,
      onSelectionChange: vi.fn(), onExecutionModeChange: vi.fn() });
  });
  await act(async () => { await result.current.runtimeAccess.listAgents(); });
  expect(result.current.actions.agents).toEqual(before);
  await act(async () => { await result.current.runtimeAccess.listAgents({ fresh: true }); });
  expect(result.current.actions.agents).toEqual(after);
  await expect(loader.load()).resolves.toEqual(after);
  expect(load).toHaveBeenCalledTimes(2);
});
