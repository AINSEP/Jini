import assert from "node:assert/strict";
import { test } from "vitest";
import { createExternalMcpAgentToolCatalog } from "../agent-tools.js";
import { buildExternalMcpRegistrations, type ExternalMcpToolDeps } from "../tool-registrations.js";

test("BUG Q-JB04-21: cancelling during the connection lookup prevents the hosted MCP probe", async () => {
  const controller = new AbortController();
  const probes: string[] = [];
  const deps = {
    workspaceId: "ws",
    authorize: async () => ({ allowed: true, reason: "fixture" }),
    requireToolPermission: async () => {},
    externalMcpServerRepo: { findByServerId: async () => {
      controller.abort();
      return { serverId: "connection", enabled: true, authMode: "none" };
    } },
    externalMcpProbe: async ({ serverId }: { serverId: string }) => {
      probes.push(serverId);
      return { ok: true, body: { tools: [] } };
    },
    approvalToolHandler: () => async () => { throw new Error("unexpected access approval"); },
    catalog: createExternalMcpAgentToolCatalog({ copy: { settingsLocation: "Settings", listToolName: "external_mcp_list" } }),
  } as unknown as ExternalMcpToolDeps;
  const probe = buildExternalMcpRegistrations(deps, { surfaceExchanges: {} as never })
    .find(tool => tool.descriptor.id === "external_mcp_test_connection")!;
  await probe.handler({
    executionId: "exec", principal: { id: "operator" }, run: { id: "run" },
    input: { id: "connection" }, signal: controller.signal,
  }).catch(error => { if (error !== controller.signal.reason) throw error; });

  assert.equal(controller.signal.aborted, true);
  assert.deepEqual(probes, []);
});
