// @vitest-environment jsdom
import { act, renderHook, testAdminKit, waitFor } from "../../../../../__tests__/fetch-query-support.js";
import { useCallback } from "react";
import type { QueryKey } from "@jini-ai/core/fetch";
import { expect, it, vi } from "vitest";
import { useAssistantRuntimePreferences } from "../use-assistant-runtime-preferences.hooks.js";
import { useChatAgentPlugins } from "../use-chat-agent-plugins.hooks.js";
import { useChatDisplayPreferences } from "../use-chat-display-preferences.hooks.js";

const namespace = "operator.choices";

function memoryPreferences<T>(initial: T) {
  let stored = initial;
  let failure: Error | undefined;
  const listeners = new Set<() => void>();
  const load = vi.fn(async () => stored);
  const save = vi.fn(async ({ next }: { next: T; previous: T }) => {
    if (failure) throw failure;
    stored = next;
  });
  const subscribe = ({ listener }: { listener: () => void }) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const invalidations = vi.fn<({ key }: { key: QueryKey }) => void>();
  function useTrackedInvalidate() {
    const invalidate = testAdminKit.query.useInvalidate();
    return useCallback((input: { key: QueryKey }) => {
      invalidations(input);
      invalidate(input);
    }, [invalidate]);
  }
  const query = { useFetchQuery: testAdminKit.query.useFetchQuery, useInvalidate: useTrackedInvalidate };
  return { load, save, subscribe, query, invalidate: invalidations, read: () => stored,
    refuse: (next: Error | undefined) => { failure = next; },
    changeElsewhere: (next: T) => { stored = next; for (const listener of listeners) listener(); },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

it("chains runtime edits against the latest request and adopts external changes after the save echo", async () => {
  const defaults = { preferSubagents: false, useClaudeInChrome: false, replyLength: "normal" } as const;
  const stored = { ...defaults, replyLength: "detailed" } as const;
  const memory = memoryPreferences<Parameters<typeof useAssistantRuntimePreferences>[0]["defaults"]>(stored);
  const { result, unmount } = renderHook(() => useAssistantRuntimePreferences({ ...memory.query, namespace, defaults, port: memory }));
  expect(result.current.preferences).toEqual(defaults);
  await waitFor(() => expect(result.current.preferences).toEqual(stored));
  const first = { ...stored, preferSubagents: true };
  const second = { ...first, useClaudeInChrome: true };
  await act(async () => {
    result.current.update({ preferSubagents: true });
    result.current.update({ useClaudeInChrome: true });
  });
  expect(memory.save.mock.calls).toEqual([[{ previous: stored, next: first }, {}], [{ previous: first, next: second }, {}]]);
  expect(memory.read()).toEqual(second);
  expect(result.current.preferences).toEqual(second);
  const external = { ...defaults, replyLength: "short" } as const;
  await waitFor(() => expect(memory.load.mock.calls.length).toBeGreaterThan(1));
  await act(async () => { memory.changeElsewhere(external); });
  expect(memory.invalidate).toHaveBeenLastCalledWith({ key: ["settings", namespace, "assistant-runtime"] });
  await waitFor(() => expect(result.current.preferences).toEqual(external));
  unmount();
  memory.invalidate.mockClear();
  memory.changeElsewhere(stored);
  expect(memory.invalidate).not.toHaveBeenCalled();
});

it("restores the saved runtime choice and clears the error after a successful retry", async () => {
  const defaults = { preferSubagents: false, useClaudeInChrome: false, replyLength: "normal" } as const;
  const memory = memoryPreferences<Parameters<typeof useAssistantRuntimePreferences>[0]["defaults"]>(defaults);
  const { result } = renderHook(() => useAssistantRuntimePreferences({ ...memory.query, namespace, defaults, port: memory }));
  await act(async () => {});
  memory.refuse(new Error("Ledger unavailable"));
  await act(async () => { result.current.update({ replyLength: "short" }); });
  expect(result.current.saveFailed).toBe(true);
  expect(result.current.preferences).toEqual(defaults);
  expect(memory.read()).toEqual(defaults);
  memory.refuse(undefined);
  await act(async () => { result.current.update({ replyLength: "detailed" }); });
  expect(result.current.saveFailed).toBe(false);
  expect(memory.read()).toEqual({ ...defaults, replyLength: "detailed" });
});

it("restores the saved plugin choice, then persists the retry and follows the latest server choice", async () => {
  const memory = memoryPreferences<"auto" | "ask" | "off">("ask");
  const { result, unmount } = renderHook(() => useChatAgentPlugins({ ...memory.query, namespace, port: memory }));
  expect(result.current.mode).toBe("auto");
  await waitFor(() => expect(result.current.mode).toBe("ask"));
  memory.refuse(new Error("Cannot store preference"));
  await act(async () => { result.current.update("off"); });
  expect(result.current).toMatchObject({ mode: "ask", saveFailed: true });
  expect(memory.read()).toBe("ask");
  expect(memory.invalidate).toHaveBeenCalledWith({ key: ["settings", namespace, "agent-plugins"] });
  memory.refuse(undefined);
  await act(async () => { result.current.update("auto"); });
  expect(result.current).toMatchObject({ mode: "auto", saveFailed: false });
  expect(memory.read()).toBe("auto");
  expect(memory.save.mock.calls).toEqual([[{ previous: "ask", next: "off" }, {}], [{ previous: "ask", next: "auto" }, {}]]);
  await waitFor(() => expect(memory.load.mock.calls.length).toBeGreaterThan(1));
  await act(async () => { memory.changeElsewhere("ask"); });
  expect(memory.invalidate).toHaveBeenLastCalledWith({ key: ["settings", namespace, "agent-plugins"] });
  await waitFor(() => expect(result.current.mode).toBe("ask"));
  unmount();
  memory.invalidate.mockClear();
  memory.changeElsewhere("off");
  expect(memory.invalidate).not.toHaveBeenCalled();
});

it("uses the last saved display state after a rejected write", async () => {
  const defaults = { toolCalls: "collapsed", showUsageLine: true, showThinking: false } as const;
  const stored = { ...defaults, toolCalls: "show" } as const;
  const memory = memoryPreferences<Parameters<typeof useChatDisplayPreferences>[0]["defaults"]>(stored);
  const port = { ...memory, subscribeToSettingsRefresh: memory.subscribe };
  const { result, unmount } = renderHook(() => useChatDisplayPreferences({ ...memory.query, namespace, defaults, port }));
  expect(result.current.preferences).toEqual(defaults);
  await waitFor(() => expect(result.current.preferences).toEqual(stored));
  memory.refuse(new Error("Ledger unavailable"));
  const first = { ...stored, showUsageLine: false };
  await act(async () => { result.current.update({ showUsageLine: false }); });
  expect(result.current.saveFailed).toBe(true);
  expect(result.current.preferences).toEqual(stored);
  expect(memory.read()).toEqual(stored);
  memory.refuse(undefined);
  const second = { ...stored, showThinking: true };
  await act(async () => { result.current.update({ showThinking: true }); });
  expect(result.current.saveFailed).toBe(false);
  expect(memory.save.mock.calls).toEqual([[{ next: first, previous: stored }], [{ next: second, previous: stored }]]);
  expect(memory.read()).toEqual(second);
  await waitFor(() => expect(memory.load.mock.calls.length).toBeGreaterThan(1));
  await act(async () => { memory.changeElsewhere(defaults); });
  expect(memory.invalidate).toHaveBeenLastCalledWith({ key: ["settings", namespace, "chat-display"] });
  await waitFor(() => expect(result.current.preferences).toEqual(defaults));
  unmount();
  memory.invalidate.mockClear();
  memory.changeElsewhere(stored);
  expect(memory.invalidate).not.toHaveBeenCalled();
});

it("shows what was stored when it differs from what was asked for", async () => {
  const load = vi.fn(async (): Promise<"auto" | "ask" | "off"> => "ask");
  const port = { load, save: async () => {}, subscribe: () => () => {} };
  const { result } = renderHook(() => useChatAgentPlugins({ ...testAdminKit.query, namespace, port }));
  await waitFor(() => expect(result.current.mode).toBe("ask"));
  await act(async () => { result.current.update("off"); });
  await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(1));
  await waitFor(() => expect(result.current.mode).toBe("ask"));
});

it("starts a new namespace from its own value and ignores an earlier save completion", async () => {
  const old = memoryPreferences<"auto" | "ask" | "off">("ask");
  const current = memoryPreferences<"auto" | "ask" | "off">("auto");
  const pending = deferred<void>();
  old.save.mockReturnValueOnce(pending.promise);
  const { result, rerender } = renderHook(({ key, port }) =>
    useChatAgentPlugins({ ...port.query, namespace: key, port }),
  { initialProps: { key: "old", port: old } });
  await waitFor(() => expect(result.current.mode).toBe("ask"));
  await act(async () => { result.current.update("off"); });
  expect(result.current.mode).toBe("off");

  rerender({ key: "current", port: current });
  expect(result.current).toMatchObject({ mode: "auto", saveFailed: false });
  await act(async () => { pending.reject(new Error("Unavailable")); });
  expect(result.current).toMatchObject({ mode: "auto", saveFailed: false });
});

it.each([true, false])("orders overlapping preference saves (first fails: %s)", async (firstFails) => {
  const memory = memoryPreferences<"auto" | "ask" | "off">("ask");
  const first = deferred<void>();
  const second = deferred<void>();
  const staleRead = deferred<"ask">();
  memory.save.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { result } = renderHook(() => useChatAgentPlugins({ ...memory.query, namespace, port: memory }));
  await waitFor(() => expect(result.current.mode).toBe("ask"));

  await act(async () => {
    result.current.update("auto");
    result.current.update("off");
  });
  expect(result.current.mode).toBe("off");
  expect(memory.save).toHaveBeenCalledTimes(1);
  await act(async () => {
    if (firstFails) first.reject(new Error("First failed"));
    else { memory.load.mockResolvedValue("auto"); first.resolve(); }
  });
  expect(memory.save).toHaveBeenCalledTimes(2);
  expect(result.current).toMatchObject({ mode: "off", saveFailed: false });

  memory.load.mockReturnValueOnce(staleRead.promise);
  await act(async () => { memory.changeElsewhere("ask"); });
  await act(async () => {
    if (firstFails) {
      memory.load.mockResolvedValue("off");
      second.resolve();
    } else {
      second.reject(new Error("Second failed"));
    }
  });
  await act(async () => staleRead.resolve("ask"));
  await waitFor(() => expect(result.current).toMatchObject({ mode: firstFails ? "off" : "auto", saveFailed: !firstFails }));
  expect(memory.save.mock.calls[1]?.[0]).toEqual({ next: "off", previous: firstFails ? "ask" : "auto" });
});
