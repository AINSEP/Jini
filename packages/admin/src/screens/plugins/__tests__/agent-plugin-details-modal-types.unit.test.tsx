import type { ComponentProps } from "react";
import { expect, it } from "vitest";
import type { AgentPluginDetailsModal } from "@jini-ai/agent-plugins/react/AgentPluginDetailsModal";
import { createAgentPluginsBinding, type AgentPluginsBinding } from "../agent-plugins-binding.js";
import { AgentPluginMemoryPanel } from "../AgentPluginMemoryPanel.js";
import type { useAgentPluginMemory } from "../hooks/use-agent-plugin-memory.hooks.js";

type ModalProps = ComponentProps<typeof AgentPluginDetailsModal>;

// Never called: the type check is the test. It fails if the two packages' shapes drift apart.
function hostWiring(
  modal: typeof AgentPluginDetailsModal,
  memory: (required: { pluginId: string }) => ReturnType<typeof useAgentPluginMemory>,
  rest: Omit<AgentPluginsBinding, "kit" | "DetailsModal">,
) {
  // Directly: a host renders the package's modal with the admin pane and memory controller.
  const panel: ModalProps["kit"]["AgentPluginMemoryPanel"] = AgentPluginMemoryPanel;
  const hook: ModalProps["useAgentPluginMemoryHook"] = memory;
  // Through the binding, which also checks every other prop of the modal.
  const binding = createAgentPluginsBinding({ ...rest, kit: { AgentPluginMemoryPanel }, DetailsModal: modal });
  return { panel, hook, binding };
}

it("type-checks the admin memory pane in the agent-plugins details modal", () => {
  expect(hostWiring).toBeTypeOf("function");
});
