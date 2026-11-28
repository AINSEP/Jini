// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { isTerminalRunStatus, type ChatMessage } from "@jini-ai/chat/core";
import { useMessagesChangeHandler } from "../hooks/messages-change.hooks.js";

it("BUG J-B27: announces the first tool result after a same-message retry", () => {
  const publishContentRefresh = vi.fn();
  const { result } = renderHook(() => useMessagesChangeHandler({
    chats: { onMessagesChange: vi.fn() }, publishContentRefresh, publishSettingsRefresh: vi.fn(), publishMessages: vi.fn(), deps: { isTerminalRunStatus },
  }));
  const first: ChatMessage = { id: "answer", runId: "run-a", role: "assistant", content: "", runStatus: "running",
    events: [{ kind: "tool_result", toolUseId: "tool-a", content: "saved A", isError: false }] };
  const retry: ChatMessage = { ...first, runId: "run-b", events: [] };
  const progress: ChatMessage = { ...retry, events: [{ kind: "tool_result", toolUseId: "tool-b", content: "saved B", isError: false }] };
  const notifications = [first, { ...first, runStatus: "failed" as const }, retry, progress, progress].map(message => {
    result.current([message]);
    return publishContentRefresh.mock.calls.length;
  });
  expect(notifications).toEqual([1, 2, 2, 3, 3]);
});
