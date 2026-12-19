import { describe, expect, it } from "vitest";

import { agentDiscoveryPending, assistantDetectAgentsRoute, toExecutionTabAgent } from "../detect-agents.js";
import { agent, PERMISSION, PRINCIPAL, raw, recordingAuthorize, WORKSPACE_ID } from "./execution-helpers.js";

type Snapshot = Awaited<ReturnType<Parameters<typeof assistantDetectAgentsRoute.handle>[0]["deps"]["detectAgents"]>>;

function deps(snapshot: Snapshot = { agents: [agent()], discoveryPending: false }) {
  const forces: boolean[] = [];
  return {
    forces,
    deps: {
      workspaceId: WORKSPACE_ID, manageAssistantPermission: PERMISSION,
      detectAgents: async ({ force }: { force: boolean }) => { forces.push(force); return snapshot; },
    },
  };
}

describe("assistantDetectAgentsRoute", () => {
  it("pins method, path, success status and no body cap", () => {
    expect(assistantDetectAgentsRoute.method).toBe("post");
    expect(assistantDetectAgentsRoute.path).toBe("/api/admin/v1/workspaces/:workspaceId/assistant/execution/detect-agents");
    expect(assistantDetectAgentsRoute.successStatus).toBeUndefined();
    expect(assistantDetectAgentsRoute.maxBodyBytes).toBeUndefined();
  });

  it("parses only a strict boolean force:true as a rescan", () => {
    expect(assistantDetectAgentsRoute.parse(raw({ force: true }))).toEqual({ ok: true, value: { force: true } });
    expect(assistantDetectAgentsRoute.parse(raw({ force: "true" }))).toEqual({ ok: true, value: { force: false } });
    expect(assistantDetectAgentsRoute.parse(raw(undefined))).toEqual({ ok: true, value: { force: false } });
  });

  it("authorizes the injected permission on assistant-execution with no entity scope, then projects each agent with the pending flag", async () => {
    const auth = recordingAuthorize();
    const { deps: d, forces } = deps({ agents: [agent({ version: "1.2.3", path: "/bin/a" }), agent({ id: "cli-b", name: "CLI B", available: false })], discoveryPending: true });
    const result = await assistantDetectAgentsRoute.handle({ input: { force: true }, deps: d, context: PRINCIPAL, authorize: auth.authorize });
    expect(auth.calls).toEqual([{ permission: PERMISSION, entityType: "assistant-execution" }]);
    expect(forces).toEqual([true]);
    expect(result).toEqual({ ok: true, value: { data: [
      { id: "cli-a", label: "CLI A", installed: true, version: "1.2.3", path: "/bin/a", discoveryPending: true },
      { id: "cli-b", label: "CLI B", installed: false, discoveryPending: true },
    ] } });
  });

  // Regression: chat waited on "Waiting for the active model catalog" for the slowest CLI (aider 11.4 s)
  // although Claude Code had answered in 0.2 s, because every row carried the scan-wide flag.
  it("marks only the agents the host still lists as unsettled pending, so a fast agent is ready while a slow one probes", async () => {
    const { deps: d } = deps({ agents: [agent({ id: "claude", name: "Claude" }), agent({ id: "aider", name: "Aider" })],
      discoveryPending: true, pendingAgentIds: ["aider"] });
    const result = await assistantDetectAgentsRoute.handle({ input: { force: false }, deps: d, context: PRINCIPAL, authorize: recordingAuthorize().authorize });
    expect(result).toEqual({ ok: true, value: { data: [
      { id: "claude", label: "Claude", installed: true, discoveryPending: false },
      { id: "aider", label: "Aider", installed: true, discoveryPending: true },
    ] } });
  });

  it("a finished scan is never pending, even when the host still names agents", () => {
    const snapshot = { agents: [], discoveryPending: false, pendingAgentIds: ["aider"] };
    expect(agentDiscoveryPending({ snapshot, agentId: "aider" })).toBe(false);
    expect(agentDiscoveryPending({ snapshot: { ...snapshot, discoveryPending: true }, agentId: "aider" })).toBe(true);
    expect(agentDiscoveryPending({ snapshot: { ...snapshot, discoveryPending: true }, agentId: "claude" })).toBe(false);
    expect(agentDiscoveryPending({ snapshot: { agents: [], discoveryPending: true }, agentId: "claude" })).toBe(true);
  });

  it("a denied principal never reaches the detector", async () => {
    const { deps: d, forces } = deps();
    await expect(assistantDetectAgentsRoute.handle({ input: { force: false }, deps: d, context: PRINCIPAL, authorize: recordingAuthorize(true).authorize }))
      .rejects.toThrow(`denied ${PERMISSION}`);
    expect(forces).toEqual([]);
  });

  it("rethrows a detector failure unchanged for the host 500, and fails closed without an authorizer", async () => {
    const d = { ...deps().deps, detectAgents: async () => { throw new Error("scan exploded"); } };
    await expect(assistantDetectAgentsRoute.handle({ input: { force: false }, deps: d, context: PRINCIPAL, authorize: recordingAuthorize().authorize }))
      .rejects.toThrow("scan exploded");
    await expect(assistantDetectAgentsRoute.handle({ input: { force: false }, deps: d, context: PRINCIPAL, authorize: undefined as never }))
      .rejects.toThrow(/no authorizer/);
  });
});

describe("toExecutionTabAgent", () => {
  it("carries models with their own reasoning, reasoning vocabularies, provenance and auth guidance", () => {
    expect(toExecutionTabAgent({ agent: agent({
      models: [{ id: "m1", label: "M1", reasoning: [{ id: "low", label: "Low" }] }, { id: "m2", label: "M2" }],
      modelsSource: "live", reasoningOptions: [{ id: "high", label: "High" }],
      reasoningInModelId: { levels: [{ id: "max", label: "Max" }] }, authStatus: "missing", authMessage: "run `a login`",
    }) })).toEqual({
      id: "cli-a", label: "CLI A", installed: true,
      models: [{ id: "m1", label: "M1", reasoning: [{ id: "low", label: "Low" }] }, { id: "m2", label: "M2" }],
      modelsSource: "live", reasoningOptions: [{ id: "high", label: "High" }],
      reasoningInModelId: { levels: [{ id: "max", label: "Max" }] }, authStatus: "missing", authMessage: "run `a login`",
    });
  });

  it("omits every empty collection and absent scalar rather than defaulting it", () => {
    expect(toExecutionTabAgent({ agent: agent({ models: [], reasoningOptions: [], reasoningInModelId: { levels: [] }, version: null }) }))
      .toEqual({ id: "cli-a", label: "CLI A", installed: true });
  });
});
