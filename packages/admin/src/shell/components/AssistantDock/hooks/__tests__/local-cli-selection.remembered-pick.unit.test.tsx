// @vitest-environment jsdom
import { resolveChatPaneSelection } from "@jini-ai/chat/react";
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { useLocalCliSelection } from "../local-cli-selection.hooks.js";

type Input = Parameters<typeof useLocalCliSelection>[0];

const agents = ["claude", "codex"].map((id) => ({ id, name: id, models: [{ id: `${id}-small`, label: "Small" }, { id: `${id}-big`, label: "Big" }] }));
const base: ExecutionConfig = {
  mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" },
  localCli: { agentId: "claude", modelByAgentId: { claude: "claude-big", codex: "codex-big" } },
};

function setup() {
  let current = base;
  const input: Input = {
    executionConfig: base, setExecutionConfig: () => {}, configLoaded: true, initialSelection: { agentId: "claude" },
    readAgentsSnapshot: () => agents, resolveChatPaneSelection,
    readSavedSelection: ({ config }) => ({ agentId: config.localCli.agentId ?? "claude" }),
    withSelection: ({ previous, selection }) => ({
      ...previous,
      localCli: { ...previous.localCli, agentId: selection.agentId, modelByAgentId: { ...previous.localCli.modelByAgentId, ...(selection.model ? { [selection.agentId]: selection.model } : {}) } },
    }),
    applyChange: ({ change }) => { const previous = current; current = change(previous); return { previous, next: current }; },
    persistWrite: async () => true,
  };
  const hook = renderHook(() => useLocalCliSelection(input));
  return { ...hook, saved: () => current.localCli };
}

it("restores another CLI's saved model when the picker switches to it with that CLI's default", async () => {
  const { result, saved } = setup();
  await act(async () => result.current.handleLocalCliSelectionChange(resolveChatPaneSelection({ agents, requested: { agentId: "codex" } })));
  expect(result.current.localCliSelection).toEqual({ agentId: "codex", model: "codex-big" });
  expect(saved().modelByAgentId).toEqual({ claude: "claude-big", codex: "codex-big" });
});

it("keeps a model the switch names explicitly", async () => {
  const { result, saved } = setup();
  await act(async () => result.current.handleLocalCliSelectionChange({ agentId: "codex", model: "codex-explicit" }));
  expect(saved().modelByAgentId).toEqual({ claude: "claude-big", codex: "codex-explicit" });
});
