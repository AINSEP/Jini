// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useLayoutEffect } from "react";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { useExecutionConfigLedger } from "../execution-config-ledger.hooks.js";

it("keeps a synchronous local write when a pre-write read settles", async () => {
  const initialConfig: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
  let resolve!: (value: { config: ExecutionConfig; loadedAt: number }) => void;
  const pending = new Promise<{ config: ExecutionConfig; loadedAt: number }>(done => { resolve = done; });
  const configLoader = { load: vi.fn(() => pending), peek: () => undefined, replace: vi.fn() };
  const retry = <T,>({ load }: { load: () => Promise<T>; signal: AbortSignal }) => load();
  const invalidate = vi.fn();
  const configKey = ["settings"];
  const subscribeRefresh = vi.fn(() => () => {});
  const onLoadFailure = vi.fn();
  const { result } = renderHook(() => useExecutionConfigLedger({ io: { current: { now: () => 100 } }, configLoader, invalidate, configKey, initialConfig, retry, subscribeRefresh, onLoadFailure }));
  const picked: ExecutionConfig = { ...initialConfig, mode: "byok" };
  act(() => result.current.setExecutionConfig(picked));
  expect(result.current.executionConfigRef.current).toBe(picked);
  await act(async () => { resolve({ config: initialConfig, loadedAt: 90 }); await pending; });
  await waitFor(() => expect(result.current.configLoaded).toBe(true));
  expect(result.current.executionConfig).toBe(picked);
  configLoader.load.mockResolvedValueOnce({ config: picked, loadedAt: 100 });
  await expect(result.current.readExecutionConfigForSend()).resolves.toBe(picked);
});

it("reports a failed background read and composes synchronous functional writes before React renders", async () => {
  const initialConfig: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
  const failure = new Error("Execution ledger unavailable");
  const configLoader = { load: vi.fn(async () => { throw failure; }), peek: () => undefined, replace: vi.fn() };
  const retry = <T,>({ load }: { load: () => Promise<T>; signal: AbortSignal }) => load();
  const onLoadFailure = vi.fn();
  const input = { io: { current: { now: () => 1_000 } }, configLoader, invalidate: vi.fn(), configKey: ["execution"],
    initialConfig, retry, subscribeRefresh: () => () => {}, onLoadFailure };
  const { result } = renderHook(() => useExecutionConfigLedger(input));
  await waitFor(() => expect(onLoadFailure).toHaveBeenCalledExactlyOnceWith(failure));
  expect(result.current.executionConfig).toBe(initialConfig);
  const set = result.current.setExecutionConfig;
  act(() => {
    set(previous => ({ ...previous, mode: "byok" }));
    set(previous => ({ ...previous, byok: { ...previous.byok, model: "pinned" } }));
    expect(result.current.executionConfigRef.current).toEqual({ ...initialConfig, mode: "byok", byok: { ...initialConfig.byok, model: "pinned" } });
  });
  expect(result.current.executionConfig).toEqual({ ...initialConfig, mode: "byok", byok: { ...initialConfig.byok, model: "pinned" } });
});


it("a no-op picker update does not suppress an in-flight settings refresh", async () => {
  const initialConfig: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
  let settle!: (value: { config: ExecutionConfig; loadedAt: number }) => void;
  const pending = new Promise<{ config: ExecutionConfig; loadedAt: number }>(resolve => { settle = resolve; });
  const configLoader = { load: vi.fn(() => pending), peek: () => undefined, replace: vi.fn() };
  const retry = <T,>({ load }: { load: () => Promise<T>; signal: AbortSignal }) => load();
  const input = { io: { current: { now: () => 100 } }, configLoader, initialConfig, retry, configKey: ["execution"],
    invalidate: vi.fn(), subscribeRefresh: () => () => {}, onLoadFailure: vi.fn() };
  const { result } = renderHook(() => useExecutionConfigLedger(input));
  act(() => result.current.setExecutionConfig(previous => previous));
  const saved: ExecutionConfig = { ...initialConfig, mode: "byok" };
  await act(async () => { settle({ config: saved, loadedAt: 100 }); });
  expect(result.current.executionConfig).toBe(saved);
  await expect(result.current.readExecutionConfigForSend()).resolves.toBe(saved);
  expect(configLoader.load).toHaveBeenCalledTimes(1);
  expect(input.invalidate).not.toHaveBeenCalled();
});

it("revalidates on the settings subscription and refreshes a send exactly at the age limit", async () => {
  let now = 100;
  const initialConfig: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
  const remote: ExecutionConfig = { ...initialConfig, mode: "byok" };
  const configLoader = { load: vi.fn(async () => ({ config: remote, loadedAt: now })), peek: () => undefined, replace: vi.fn() };
  const retry = <T,>({ load }: { load: () => Promise<T>; signal: AbortSignal }) => load();
  let revalidate!: () => void;
  const unsubscribe = vi.fn();
  const subscribeRefresh = ({ revalidate: listener }: { revalidate: () => void }) => { revalidate = listener; return unsubscribe; };
  const invalidate = vi.fn();
  const input = { io: { current: { now: () => now } }, configLoader, initialConfig, retry, configKey: ["execution"], invalidate, subscribeRefresh, onLoadFailure: vi.fn() };
  const { result, unmount } = renderHook(() => useExecutionConfigLedger(input));
  await act(async () => {});
  await act(async () => { revalidate(); });
  expect(invalidate.mock.calls).toEqual([[{ key: ["execution"] }]]);
  expect(configLoader.load).toHaveBeenCalledTimes(2);
  now = 5_099;
  await expect(result.current.readExecutionConfigForSend()).resolves.toBe(remote);
  expect(configLoader.load).toHaveBeenCalledTimes(2);
  now = 5_100;
  await act(async () => { expect(await result.current.readExecutionConfigForSend()).toBe(remote); });
  expect(configLoader.load).toHaveBeenCalledTimes(3);
  expect(invalidate.mock.calls).toEqual([[{ key: ["execution"] }], [{ key: ["execution"] }]]);
  unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('refuses a send read from a consumer layout effect until passive lifecycle setup completes', async () => {
  const initialConfig: ExecutionConfig = { mode: 'local-cli', byok: { protocol: 'openai', providerId: null, apiKey: '', baseUrl: '', model: '' }, localCli: { agentId: null } };
  const configLoader = { load: vi.fn(async () => ({ config: initialConfig, loadedAt: 100 })), peek: () => undefined, replace: vi.fn() };
  const retry = <T,>({ load }: { load: () => Promise<T>; signal: AbortSignal }) => load();
  let earlyRead!: Promise<ExecutionConfig>;
  const input = { io: { current: { now: () => 100 } }, configLoader, initialConfig, retry,
    invalidate: vi.fn(), configKey: ['execution'], subscribeRefresh: () => () => {}, onLoadFailure: vi.fn() };
  const { result } = renderHook(() => {
    const ledger = useExecutionConfigLedger(input);
    useLayoutEffect(() => {
      earlyRead = ledger.readExecutionConfigForSend();
      void earlyRead.catch(() => {});
    }, []);
    return ledger;
  });
  await expect(earlyRead).rejects.toThrow('assistant dock execution config lifecycle is missing');
  await waitFor(() => expect(result.current.configLoaded).toBe(true));
  await expect(result.current.readExecutionConfigForSend()).resolves.toEqual(initialConfig);
  expect(configLoader.load.mock.calls).toEqual([[]]);
  expect(input.onLoadFailure.mock.calls).toEqual([]);
});
