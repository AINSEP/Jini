import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import type { AssistantProbeVerdictDto } from "@jini-ai/core/contracts/site/cms-assistant";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import {
  authorizeAssistantExecution, resolveTestAgentOutcome,
  type AssistantExecutionRoutePrincipal, type ExecutionDetectedAgent,
} from "./execution-shared.js";

/** The host's per-agent probe: a fresh, uncached detection scoped to the one requested id. */
export type TestAgentFn = (required: { agentId: string }, optional?: Record<string, never>) => Promise<readonly ExecutionDetectedAgent[]>;

/** The deps this route reads: the host's assistant-management permission and its scoped detector. */
interface AssistantTestAgentRouteDeps {
  manageAssistantPermission: string;
  testAgent: TestAgentFn;
}

/**
 * POST re-probes ONE detected code-agent CLI and reports whether it is usable — the per-agent Test
 * button. It deliberately does NOT dispatch a real prompt: a settings screen that silently bills the
 * operator for a model call is a different promise than "check this is set up".
 *
 * Outcome split: **200 `{ok:false}`** — the probe RAN and the CLI is not usable (missing, or needs
 * authentication); that verdict is the answer, so it is a value. **5xx** — the probe itself could
 * not run (rethrown for the host's 500); there is no verdict to report.
 */
export const assistantTestAgentRoute = defineJsonRoute<{ agentId: string; model: string }, AssistantProbeVerdictDto, AssistantTestAgentRouteDeps, AssistantExecutionRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/assistant/execution/test-agent",
  parse: (raw) => {
    const body = (raw.body ?? {}) as Record<string, unknown>;
    return ok({ value: { agentId: String(body.agentId ?? "").trim(), model: String(body.model ?? "").trim() } });
  },
  handle: async ({ input, deps, authorize }) => {
    await authorizeAssistantExecution({ authorize, permission: deps.manageAssistantPermission });
    // After authorization, as the hand-written route checked it: an unauthorized caller gets the 403.
    if (!input.agentId) rejectRoute({ status: 400, error: "'agentId' is required", code: "BAD_REQUEST" });
    const agents = await deps.testAgent({ agentId: input.agentId });
    const agent = agents.find((candidate) => candidate.id === input.agentId);
    if (!agent || !agent.available) {
      return ok({ value: { ok: false, message: `'${input.agentId}' was not found on this server's PATH.` } });
    }
    return ok({ value: resolveTestAgentOutcome({ agent, model: input.model }) });
  },
});
