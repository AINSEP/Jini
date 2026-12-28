import { expect, test } from "vitest";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { createExecutionSettingsLedger } from "../execution-settings-ledger.js";

const defaults: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
const scalarKeys = ["localCli.agentId", "localCli.model", "localCli.reasoning"];
const mapKeys = ["localCli.modelByAgentId", "localCli.reasoningByAgentId"];

/** A ledger over an in-memory host that, like the real one, only accepts registered keys. */
function host(registered: readonly string[], seed: Record<string, unknown> = {}) {
  const rows = new Map<string, unknown>(registered.map((key) => [key, seed[key] ?? (mapKeys.includes(key) ? {} : "")]));
  const port = {
    getSettingsEffective: async () => [...rows].map(([key, value]) => ({ key, value })),
    setSetting: async ({ key, valueJson }: { key: string; valueJson: unknown }) => {
      if (key.startsWith("localCli.") && !rows.has(key)) throw new Error(`unregistered ${key}`);
      rows.set(key, valueJson);
    },
  };
  const create = () => createExecutionSettingsLedger({ port, defaults, isUnregisteredNamespace: () => false, reportRestoreFailure: () => {} }, {});
  return { rows, create };
}

const twoAgents: ExecutionConfig["localCli"] = {
  agentId: "codex",
  modelByAgentId: { claude: "opus", codex: "gpt" },
  reasoningByAgentId: { claude: "high", codex: "low" },
};

test("every agent keeps its own model and reasoning across a reload", async () => {
  const { create } = host([...scalarKeys, ...mapKeys]);
  await create().saveExecutionConfig({ next: { ...defaults, localCli: twoAgents }, previous: defaults }, {});
  await expect(create().loadExecutionConfig({}, {})).resolves.toMatchObject({ localCli: twoAgents });
});

test("loads the old one-scalar shape, with or without the map definitions", async () => {
  const seed = { "localCli.agentId": "claude", "localCli.model": "opus", "localCli.reasoning": "high" };
  for (const keys of [scalarKeys, [...scalarKeys, ...mapKeys]]) {
    const loaded = await host(keys, seed).create().loadExecutionConfig({}, {});
    expect(loaded.localCli).toEqual({ agentId: "claude", modelByAgentId: { claude: "opus" }, reasoningByAgentId: { claude: "high" } });
  }
});

test("the selected agent's scalar wins over a stale map entry, including a cleared one", async () => {
  const { create } = host([...scalarKeys, ...mapKeys], {
    "localCli.agentId": "claude", "localCli.model": "sonnet", "localCli.reasoning": "",
    "localCli.modelByAgentId": { claude: "opus", codex: "gpt", broken: 7 },
    "localCli.reasoningByAgentId": { claude: "high" },
  });
  const loaded = await create().loadExecutionConfig({}, {});
  expect(loaded.localCli).toEqual({ agentId: "claude", modelByAgentId: { claude: "sonnet", codex: "gpt" } });
});

test("a host without the map definitions still saves the selected pick", async () => {
  const { create, rows } = host(scalarKeys);
  await create().saveExecutionConfig({ next: { ...defaults, localCli: twoAgents }, previous: defaults }, {});
  expect([rows.get("localCli.agentId"), rows.get("localCli.model"), rows.get("localCli.reasoning")]).toEqual(["codex", "gpt", "low"]);
  expect(mapKeys.some((key) => rows.has(key))).toBe(false);
});
