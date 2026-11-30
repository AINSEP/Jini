import { expect, it, vi } from "vitest";
import { runVisitorKeyTest, runVisitorTestConnection } from "../visitor-credential-form-actions.js";
import type { ByokConfig, ConnectionTestState, ExecutionPort, ModelDiscoveryState } from "../visitor-credential-form-port.js";

const config: ByokConfig = { protocol: "openai", providerId: "manual", apiKey: "typed-key", baseUrl: "https://manual.test/v1", model: "chosen" };

it("treats an absent model-list method as an empty discovery without changing the chosen model", async () => {
  const setDiscovery = vi.fn<(state: ModelDiscoveryState) => void>();
  let draft = { ...config };
  await runVisitorKeyTest({ port: { testConnection: async () => ({ ok: true }) }, config, setDiscovery, setConfig: update => { draft = update(draft); }, preferredModel: "preferred", describeProbeError: ({ fallback }) => fallback });
  expect(setDiscovery.mock.calls).toEqual([[{ status: "loading" }], [{ status: "ok", models: [] }]]);
  expect(draft).toEqual(config);
});

it("keeps the connection successful when the transport has no model-list method", async () => {
  const testConnection = vi.fn<NonNullable<ExecutionPort["testConnection"]>>(async () => ({ ok: true, message: "Authenticated" }));
  const setDiscovery = vi.fn<(state: ModelDiscoveryState) => void>();
  const setConnectionTest = vi.fn<(state: ConnectionTestState) => void>();
  await runVisitorTestConnection({ port: { testConnection }, config, setDiscovery, setConnectionTest, describeProbeError: ({ fallback }) => fallback });
  expect(testConnection.mock.calls).toEqual([[config]]);
  expect(setConnectionTest.mock.calls).toEqual([[{ status: "testing" }], [{ status: "ok", message: "Authenticated" }]]);
  expect(setDiscovery.mock.calls).toEqual([]);
});
