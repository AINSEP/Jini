// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { useStoredAdminKey, useExecutionConfig } from "../execution-config.hooks.js";

it("settles a terminal credential load failure as false and reports the original failure", async () => {
  const error = new Error("unavailable");
  const credentialLoader = { load: vi.fn(() => Promise.reject(error)), peek: () => undefined, replace: vi.fn() };
  const onLoadFailure = vi.fn();
  const credentialKey = ["admin-execution-credential", "principal:a", "presence"];
  const invalidate = vi.fn();
  const subscribeRefresh = vi.fn(() => () => {});
  const retry = <T,>({ load }: { load: () => Promise<T>; signal: AbortSignal }) => load();
  const { result } = renderHook(() => useStoredAdminKey({ credentialLoader, invalidate, credentialKey, retry, subscribeRefresh, onLoadFailure }));
  expect(result.current).toBeNull();
  await waitFor(() => expect(onLoadFailure).toHaveBeenCalledWith(error));
  expect(result.current).toBe(false);
  expect(credentialLoader.load).toHaveBeenCalledWith();
});

it("keeps presence and config loaders distinct and scopes both keys to the principal", async () => {
  const initialConfig: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
  const port = { loadConfig: vi.fn(async () => initialConfig), loadCredential: vi.fn(async () => ({ isSet: true })), now: () => 50 };
  const calls: { key: readonly unknown[]; staleTime: number | undefined; fetch: (() => Promise<unknown>) | undefined }[] = [];
  let queryScope = "principal:a";
  const retry = <T,>({ load }: { load: () => Promise<T>; signal: AbortSignal }) => load();
  const io = { retry, subscribeRefresh: () => () => {}, onLoadFailure: vi.fn() };
  const input: Parameters<typeof useExecutionConfig>[0] = {
    port, initialConfig, namespace: "execution", useBootScopeHook: () => ({ queryScope, checking: false, principalId: queryScope }),
    useCachedLoaderHook: (required, optional) => {
      calls.push({ key: required.key, staleTime: optional?.staleTime, fetch: required.fetch });
      return { peek: () => undefined, load: async () => { throw new Error("loader is not used by the fake ledger"); }, replace: vi.fn() };
    },
    useInvalidateHook: () => vi.fn(),
    useLedgerHook: () => ({ executionConfig: initialConfig, executionConfigRef: { current: initialConfig }, setExecutionConfig: vi.fn(), configLoaded: false, readExecutionConfigForSend: async () => initialConfig }),
    useStoredKeyHook: () => null, ledgerIo: io, storedKeyIo: io, applyChange: () => null, persistWrite: async () => true,
  };
  const { rerender } = renderHook(() => useExecutionConfig(input));
  expect(calls.map(call => call.key)).toEqual([["settings", "execution", "principal:a", "dock"], ["admin-execution-credential", "principal:a", "presence"]]);
  await expect(calls[0]?.fetch?.()).resolves.toEqual({ config: initialConfig, loadedAt: 50 });
  await expect(calls[1]?.fetch?.()).resolves.toEqual({ isSet: true });
  expect(port.loadConfig).toHaveBeenCalledTimes(1);
  expect(port.loadCredential).toHaveBeenCalledTimes(1);
  queryScope = "principal:b";
  rerender();
  expect(calls.slice(2).map(call => call.key)).toEqual([["settings", "execution", "principal:b", "dock"], ["admin-execution-credential", "principal:b", "presence"]]);
  expect(calls.map(call => call.staleTime)).toEqual([Infinity, Infinity, Infinity, Infinity]);
});

it("refreshes credential presence on the settings feed and aborts its retry on unmount", async () => {
  const credentialLoader = { load: vi.fn().mockResolvedValueOnce({ isSet: true }).mockResolvedValueOnce({ isSet: false }),
    peek: () => undefined, replace: vi.fn() };
  const credentials = ["admin-execution-credential", "principal:b", "presence"];
  const invalidate = vi.fn();
  let refresh!: () => void;
  const unsubscribe = vi.fn();
  const subscribeRefresh = ({ revalidate }: { revalidate: () => void }) => { refresh = revalidate; return unsubscribe; };
  let signal: AbortSignal | undefined;
  const retry = <T,>({ load, signal: current }: { load: () => Promise<T>; signal: AbortSignal }) => {
    signal = current;
    return load();
  };
  const onLoadFailure = vi.fn();
  const { result, unmount } = renderHook(() => useStoredAdminKey({
    credentialLoader, invalidate, credentialKey: credentials, retry, subscribeRefresh, onLoadFailure,
  }));
  await waitFor(() => expect(result.current).toBe(true));
  refresh();
  await waitFor(() => expect(result.current).toBe(false));
  expect(invalidate).toHaveBeenCalledExactlyOnceWith({ key: credentials });
  expect(credentialLoader.load.mock.calls).toEqual([[], []]);
  expect(signal?.aborted).toBe(false);
  unmount();
  expect(signal?.aborted).toBe(true);
  expect(unsubscribe.mock.calls).toEqual([[]]);
});

it("does not report credential cancellation as a read failure", async () => {
  const rejection = new DOMException("page closed", "AbortError");
  const pending = Promise.reject(rejection);
  const credentialLoader = { load: () => pending, peek: () => undefined, replace: vi.fn() };
  const onLoadFailure = vi.fn();
  const { result } = renderHook(() => useStoredAdminKey({
    credentialLoader, invalidate: vi.fn(), credentialKey: ["credential"], onLoadFailure,
    retry: ({ load }) => load(), subscribeRefresh: () => () => {},
  }));
  await act(async () => { await pending.catch(() => {}); });
  expect(result.current).toBeNull();
  expect(onLoadFailure).not.toHaveBeenCalled();
});

it.each(["resolve", "reject"] as const)("ignores a late credential %s settlement after unmount", async settlement => {
  let resolveLoad!: (value: { isSet: boolean }) => void;
  let rejectLoad!: (error: unknown) => void;
  const pending = new Promise<{ isSet: boolean }>((resolve, reject) => { resolveLoad = resolve; rejectLoad = reject; });
  const onLoadFailure = vi.fn();
  const { result, unmount } = renderHook(() => useStoredAdminKey({
    credentialLoader: { load: () => pending, peek: () => undefined, replace: vi.fn() },
    invalidate: vi.fn(), credentialKey: ["credential"], onLoadFailure,
    retry: ({ load }) => load(), subscribeRefresh: () => () => {},
  }));
  expect(result.current).toBeNull();
  unmount();
  await act(async () => {
    if (settlement === "resolve") resolveLoad({ isSet: true });
    else rejectLoad(new Error("load failed after unmount"));
    await pending.catch(() => {});
  });
  expect(result.current).toBeNull();
  expect(onLoadFailure).not.toHaveBeenCalled();
});

it("keeps presence unknown while a restart retry is pending, then accepts its result", async () => {
  const initialFailure = new Error("API restarting");
  let finish!: (value: { isSet: boolean }) => void;
  const pending = new Promise<{ isSet: boolean }>(resolve => { finish = resolve; });
  const load = vi.fn<() => Promise<{ isSet: boolean }>>()
    .mockRejectedValueOnce(initialFailure).mockReturnValueOnce(pending);
  const onLoadFailure = vi.fn();
  const retry: Parameters<typeof useStoredAdminKey>[0]["retry"] = async ({ load }) => {
    try { return await load(); } catch { return load(); }
  };
  const input: Parameters<typeof useStoredAdminKey>[0] = {
    credentialLoader: { load, peek: () => undefined, replace: vi.fn() },
    invalidate: vi.fn(), credentialKey: ["credential"], onLoadFailure,
    retry, subscribeRefresh: () => () => {},
  };
  const { result } = renderHook(() => useStoredAdminKey(input));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(result.current).toBeNull();
  expect(onLoadFailure).not.toHaveBeenCalled();
  await act(async () => { finish({ isSet: true }); });
  expect(result.current).toBe(true);
  expect(onLoadFailure).not.toHaveBeenCalled();
});

it.each(["resolve", "reject"])("ignores a late %s state settlement after unmount", async outcome => {
  let resolve!: (value: { isSet: boolean }) => void;
  let reject!: (reason: unknown) => void;
  const pending = new Promise<{ isSet: boolean }>((yes, no) => { resolve = yes; reject = no; });
  const onLoadFailure = vi.fn();
  const unsubscribe = vi.fn();
  const input: Parameters<typeof useStoredAdminKey>[0] = {
    credentialLoader: { load: () => pending, peek: () => undefined, replace: vi.fn() },
    invalidate: vi.fn(), credentialKey: ["credential"], onLoadFailure,
    retry: ({ load }) => load(), subscribeRefresh: () => unsubscribe,
  };
  const { result, unmount } = renderHook(() => useStoredAdminKey(input));
  expect(result.current).toBeNull();
  unmount();
  await act(async () => {
    if (outcome === "resolve") resolve({ isSet: true });
    else reject(new Error("late credential failure"));
  });
  expect(result.current).toBeNull();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(onLoadFailure).not.toHaveBeenCalled();
});
