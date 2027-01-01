// @vitest-environment jsdom
import { act, renderHook as rawRenderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SiteAssistantCredential, SiteAssistantCredentialPatch } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import { AdminKitProvider, type AdminKit } from "../../../react/kit.js";
import { fakeAdminKit } from "../../../react/testing-kit.js";
import { useVisitorCredentialForm } from "../use-visitor-credential-form.hooks.js";
import type { ExecutionPort, VisitorCredentialFormDependencies, VisitorCredentialFormPort } from "../visitor-credential-form-port.js";
import { TEST_PRESET_RULES } from "./fixtures/preset-rules.js";
import { TEST_PROVIDER_PRESETS } from "./fixtures/provider-presets.js";

/** The hook's Save lane is the admin kit's `useSerialWrites`, so it mounts under a kit. */
function renderHook<R>(callback: () => R, kit: AdminKit = fakeAdminKit()) {
  return rawRenderHook(callback, { wrapper: ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider> });
}

// The host's characterization suite drives the same hook through its real wiring; these cover the
// engine seam with fakes: hydration, credential selection and the submission resets.
function credential(overrides: Partial<SiteAssistantCredential> = {}): SiteAssistantCredential {
  return { isSet: false, masked: null, provider: "anthropic", baseUrl: null, model: null, updatedAt: null, ...overrides };
}

function fakePort(initial = credential()) {
  let current = initial;
  const writes: SiteAssistantCredentialPatch[] = [];
  const port: VisitorCredentialFormPort = {
    getAssistantSiteCredential: async () => ({ data: current }),
    setAssistantSiteCredential: async (patch) => {
      writes.push(patch);
      current = { ...current, ...(patch.apiKey ? { isSet: true } : {}), updatedAt: "now" };
      return { data: current };
    },
  };
  return { port, writes };
}

function deps(port: VisitorCredentialFormPort, overrides: Partial<VisitorCredentialFormDependencies> = {}): VisitorCredentialFormDependencies {
  const executionPort: ExecutionPort = { testConnection: async () => ({ ok: true }), listModels: async () => ["m1"] } as unknown as ExecutionPort;
  return {
    port,
    presetRules: TEST_PRESET_RULES,
    presets: TEST_PROVIDER_PRESETS,
    defaultPresetId: "anthropic",
    preferredModel: "preferred",
    createExecutionPort: () => executionPort,
    rules: {
      describeApiError: ({ e, fallback }) => (e instanceof Error ? `api:${e.message}` : fallback),
      describeProbeError: ({ e, fallback }) => (e instanceof Error ? e.message : fallback),
      storedKeyIsForOtherEndpoint: () => false,
      hasUsableKey: ({ apiKey, stored }) => Boolean(apiKey.trim()) || stored?.isSet === true,
      storedKeyBlocksProbe: () => false,
    },
    ...overrides,
  };
}

async function mount(d: VisitorCredentialFormDependencies, kit?: AdminKit) {
  const hook = renderHook(() => useVisitorCredentialForm(d), kit);
  await waitFor(() => expect(hook.result.current.loadState.status).toBe("ready"));
  return hook;
}

describe("useVisitorCredentialForm (engine seam)", () => {
  it("starts on the host's default preset and hydrates from the injected port", async () => {
    const { port } = fakePort(credential({ isSet: true, provider: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "m" }));
    const { result } = await mount(deps(port, { rules: { ...deps(port).rules, storedKeyIsForOtherEndpoint: () => true } }));
    expect(result.current.config).toMatchObject({ protocol: "openai", providerId: "openrouter", model: "m" });
    expect(result.current.hasStoredKey).toBe(true);
    expect(result.current.storedKeyIsForOtherEndpoint).toBe(true);
    expect(result.current.dirty).toBe(false);
  });

  it("reports the host's load-error copy", async () => {
    const port: VisitorCredentialFormPort = { getAssistantSiteCredential: () => Promise.reject(new Error("down")), setAssistantSiteCredential: vi.fn() };
    const { result } = renderHook(() => useVisitorCredentialForm(deps(port)));
    await waitFor(() => expect(result.current.loadState).toEqual({ status: "error", message: "api:down" }));
  });

  it("selects a preset by id from the host catalog, marks dirty, resets probes; unknown ids are ignored", async () => {
    const { port } = fakePort();
    const { result } = await mount(deps(port));
    await act(async () => { await result.current.runTestConnection(); });
    expect(result.current.connectionTest.status).toBe("ok");
    act(() => result.current.selectPresetById({ presetId: "google-gemini" }));
    expect(result.current.config).toMatchObject({ providerId: "google-gemini", baseUrl: "https://generativelanguage.googleapis.com" });
    expect(result.current.preset?.id).toBe("google-gemini");
    expect(result.current.connectionTest).toEqual({ status: "idle" });
    expect(result.current.dirty).toBe(true);
    act(() => result.current.selectPresetById({ presetId: "no-such-preset" }));
    expect(result.current.config.providerId).toBe("google-gemini");
  });

  it("Save key sends the key alone and clears the field; Save settings clears dirty", async () => {
    const { port, writes } = fakePort();
    const { result } = await mount(deps(port, { createExecutionPort: () => ({}) as ExecutionPort }));
    act(() => result.current.editConfig({ ...result.current.config, apiKey: " sk-typed ", model: "chosen" }));
    await act(async () => { await result.current.saveKey(); });
    expect(writes[0]).toEqual({ apiKey: "sk-typed" });
    expect(result.current.config.apiKey).toBe("");
    expect(result.current.saveState).toEqual({ status: "saved", at: "now" });
    expect(result.current.dirty).toBe(true);
    await act(async () => { await result.current.saveSettings(); });
    expect(writes[1]).toEqual({ provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "chosen" });
    expect(result.current.dirty).toBe(false);
    expect(result.current.settingsSaveState).toEqual({ status: "saved", at: "now" });
  });

  it("Test Key seeds the empty model with the host's preferred model", async () => {
    const { port } = fakePort();
    const executionPort = { listModels: async () => ["a", "preferred"] } as unknown as ExecutionPort;
    const { result } = await mount(deps(port, { createExecutionPort: () => executionPort }));
    await act(async () => { await result.current.runKeyTest(); });
    expect(result.current.discovery).toEqual({ status: "ok", models: ["a", "preferred"] });
    expect(result.current.config.model).toBe("preferred");
  });

  it("queues both Save presses through the admin kit's serial-write lane", async () => {
    const { port, writes } = fakePort();
    const lane: Promise<unknown>[] = [];
    const kit = fakeAdminKit({ hooks: { useSerialWrites: () => ({ run: ({ task }) => { const p = task(); lane.push(p); return p; } }) } });
    const { result } = await mount(deps(port), kit);
    act(() => result.current.editConfig({ ...result.current.config, apiKey: "sk-typed" }));
    await act(async () => { await result.current.saveKey(); });
    await act(async () => { await result.current.saveSettings(); });
    expect(lane).toHaveLength(2);
    expect(writes).toHaveLength(2);
  });
});

it("keeps independent save failures visible and never commits either failed write", async () => {
  const { port, writes } = fakePort();
  const setAssistantSiteCredential = vi.fn<VisitorCredentialFormPort["setAssistantSiteCredential"]>(async () => { throw new Error("store offline"); });
  const { result } = await mount(deps({ ...port, setAssistantSiteCredential }));
  act(() => result.current.editConfig({ ...result.current.config, apiKey: "  ", model: "mine" }));
  await act(() => result.current.saveKey());
  expect(setAssistantSiteCredential.mock.calls).toEqual([]);
  act(() => result.current.editConfig({ ...result.current.config, apiKey: "  test-key  " }));
  await act(() => result.current.saveKey());
  expect(result.current.saveState).toEqual({ status: "error", message: "api:store offline" });
  expect(result.current.settingsSaveState).toEqual({ status: "idle" });
  expect(result.current.config.apiKey).toBe("  test-key  ");
  await act(() => result.current.saveSettings());
  expect(result.current.settingsSaveState).toEqual({ status: "error", message: "api:store offline" });
  expect(result.current.dirty).toBe(true);
  expect(result.current.hasStoredKey).toBe(false);
  expect(setAssistantSiteCredential.mock.calls).toEqual([
    [{ apiKey: "test-key" }],
    [{ provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "mine" }],
  ]);
  expect(writes).toEqual([]);
});

it("keeps a successful connection result when refreshing model discovery fails", async () => {
  const { port } = fakePort();
  const listModels = vi.fn<NonNullable<ExecutionPort["listModels"]>>(async () => { throw new Error("models not available"); });
  const testConnection = vi.fn<ExecutionPort["testConnection"]>(async () => ({ ok: true, message: "Connected" }));
  const { result } = await mount(deps(port, { createExecutionPort: () => ({ testConnection, listModels }) }));
  const custom = { ...result.current.config, apiKey: "test-key", baseUrl: "https://manual-provider.test/v1", model: "mine" };
  act(() => result.current.editConfig(custom));
  await act(() => result.current.runKeyTest());
  expect(result.current.discovery).toEqual({ status: "error", message: "models not available" });
  listModels.mockClear();
  await act(() => result.current.runTestConnection());
  expect(result.current.connectionTest).toEqual({ status: "ok", message: "Connected" });
  expect(result.current.discovery).toEqual({ status: "error", message: "models not available" });
  expect(testConnection.mock.calls).toEqual([[custom]]);
  expect(listModels.mock.calls).toEqual([[custom]]);
  testConnection.mockRejectedValueOnce(new Error("connection refused"));
  await act(() => result.current.runTestConnection());
  expect(result.current.connectionTest).toEqual({ status: "error", message: "connection refused" });
  expect(listModels.mock.calls).toEqual([[custom]]);
});

it("does not describe a hydration failure after the form unmounts", async () => {
  let settle!: () => void;
  const pending = new Promise<{ data: SiteAssistantCredential }>((_resolve, reject) => {
    settle = () => reject(new Error("late failure"));
  });
  const { port } = fakePort();
  const describeApiError = vi.fn(deps(port).rules.describeApiError);
  const d = deps({ ...port, getAssistantSiteCredential: () => pending });
  d.rules = { ...d.rules, describeApiError };
  const { result, unmount } = renderHook(() => useVisitorCredentialForm(d));
  expect(result.current.loadState).toEqual({ status: "loading" });
  const before = result.current;
  unmount();
  await act(async () => { settle(); await pending.catch(() => undefined); });
  expect(result.current).toBe(before);
  expect(describeApiError.mock.calls).toEqual([]);
});

it("blocks both explicit probes when the stored credential belongs to another endpoint", async () => {
  const { port } = fakePort(credential({ isSet: true }));
  const listModels = vi.fn<NonNullable<ExecutionPort["listModels"]>>(async () => ["private-model"]);
  const testConnection = vi.fn<ExecutionPort["testConnection"]>(async () => ({ ok: true }));
  const d = deps(port, { createExecutionPort: () => ({ listModels, testConnection }) });
  d.rules = { ...d.rules, storedKeyIsForOtherEndpoint: () => true, storedKeyBlocksProbe: () => true };
  const { result } = await mount(d);
  await act(async () => { await result.current.runKeyTest(); await result.current.runTestConnection(); });
  expect(result.current.discovery).toEqual({ status: "idle" });
  expect(result.current.connectionTest).toEqual({ status: "idle" });
  expect(listModels.mock.calls).toEqual([]);
  expect(testConnection.mock.calls).toEqual([]);
});

it("supports connection testing without an optional model-discovery port", async () => {
  const { port } = fakePort();
  const testConnection = vi.fn<ExecutionPort["testConnection"]>(async () => ({ ok: true, message: "Connected without discovery" }));
  const { result } = await mount(deps(port, { createExecutionPort: () => ({ testConnection }) }));
  const custom = { ...result.current.config, baseUrl: "https://manual-provider.test/v1", apiKey: "fixture-key", model: "keep-my-model" };
  act(() => result.current.editConfig(custom));
  await act(() => result.current.runKeyTest());
  expect(result.current.discovery).toEqual({ status: "ok", models: [] });
  expect(result.current.config.model).toBe("keep-my-model");
  await act(() => result.current.runTestConnection());
  expect(result.current.connectionTest).toEqual({ status: "ok", message: "Connected without discovery" });
  expect(result.current.discovery).toEqual({ status: "ok", models: [] });
  expect(testConnection.mock.calls).toEqual([[custom]]);
});

it("hides the typed key when a provider's error repeats it, in both probe statuses", async () => {
  const typedKey = ["typed", "key", "0".repeat(40)].join("-");
  const echo = `Key ${typedKey} was rejected.`;
  const masked = "Key [key hidden] was rejected.";
  const testConnection = vi.fn<ExecutionPort["testConnection"]>(async () => ({ ok: false, message: echo }));
  const listModels = vi.fn<NonNullable<ExecutionPort["listModels"]>>(() => Promise.reject(new Error(echo)));
  const { port } = fakePort();
  const { result } = await mount(deps(port, { createExecutionPort: () => ({ testConnection, listModels }) }));
  act(() => result.current.editConfig({ ...result.current.config, apiKey: typedKey, baseUrl: "https://custom.test/v1", model: "m" }));

  await act(async () => { await result.current.runTestConnection(); });
  expect(result.current.connectionTest).toEqual({ status: "error", message: masked });
  await act(async () => { await result.current.runKeyTest(); });
  expect(result.current.discovery).toEqual({ status: "error", message: masked });

  testConnection.mockRejectedValueOnce(new Error(echo));
  await act(async () => { await result.current.runTestConnection(); });
  expect(result.current.connectionTest).toEqual({ status: "error", message: masked });

  testConnection.mockResolvedValueOnce({ ok: true, message: echo });
  await act(async () => { await result.current.runTestConnection(); });
  expect(result.current.connectionTest).toEqual({ status: "ok", message: masked });
  expect(result.current.discovery).toEqual({ status: "error", message: masked });
});
