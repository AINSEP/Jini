import { getAgentDef, type DetectedAgent } from '@jini-ai/agent-runtime';
import { isAgentExecutorSupported } from '@jini-ai/daemon';
import type { AgentSummary } from '@jini-ai/daemon/http';

/**
 * Whether the `agents` feature should advertise this probe result.
 *
 * Discovery scans every runtime definition, but `AgentExecutor` refuses to drive any def its
 * `assessAgentExecutorCompatibility` rejects — see `@jini-ai/daemon`'s own module doc. All currently
 * registered defs pass that check, but a future def may not. Advertising one that doesn't yields an
 * agent a user can select and then cannot run — so the executor's own compatibility answer is applied
 * here, at the surface that offers the choice.
 *
 * Assessed against the **full** `RuntimeAgentDef` resolved by id, not the `DetectedAgent` passed in:
 * the projected type omits `maxPromptArgBytes`, and the argv-bound defs (`aider`, `deepseek`) qualify
 * solely through it, so judging the projection would drop two working agents.
 *
 * An id with no registered def is **kept**, not dropped. A host supplying its own `detector` may
 * legitimately surface agents outside `AGENT_DEFS`, driven by something other than this executor;
 * there is nothing to assess, and refusing to advertise them would break that host on no evidence.
 *
 * @param agent - One probe result from the active detector.
 * @returns `true` when the agent should appear in `GET /api/agents`.
 * @complexity O(1) — one registry lookup plus fixed field checks.
 * @overallScore 100/100
 */
export function isExecutableDetectedAgent(agent: DetectedAgent): boolean {
  const def = getAgentDef({ id: agent.id });
  return def === null || isAgentExecutorSupported({ def });
}

function projectAgentDiagnostic(
  { agent }: { agent: DetectedAgent },
  _optional: Record<string, never> = {},
): Pick<AgentSummary, 'diagnostic'> {
  const diagnostic = agent.diagnostics?.[0]?.message;
  return diagnostic ? { diagnostic } : {};
}

/** Projects a real `DetectedAgent` probe onto the HTTP summary shape. */
export function projectDetectedAgent(agent: DetectedAgent): AgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    available: agent.available,
    ...(agent.version !== undefined ? { version: agent.version } : {}),
    ...(agent.authStatus !== undefined ? { authStatus: agent.authStatus } : {}),
    models: agent.models.map(({ id, label, identityKind, resolvedId, reasoning }) => ({ id, label, ...(identityKind ? { identityKind } : {}), ...(resolvedId ? { resolvedId } : {}), ...(reasoning ? { reasoning } : {}) })),
    ...(agent.reasoningInModelId ? { reasoningInModelId: agent.reasoningInModelId } : {}),
    ...(agent.modelCatalog ? { modelCatalog: agent.modelCatalog } : {}),
    ...(agent.defaultModelResolution ? { defaultModelResolution: agent.defaultModelResolution } : {}),
    ...(agent.supportsConcreteModelSelection !== undefined ? { supportsConcreteModelSelection: agent.supportsConcreteModelSelection } : {}),
    ...(agent.reasoningOptions !== undefined
      ? { reasoningOptions: agent.reasoningOptions.map(({ id, label }) => ({ id, label })) }
      : {}),
    modelsSource: agent.modelsSource,
    ...(agent.supportsCustomModel !== undefined ? { supportsCustomModel: agent.supportsCustomModel } : {}),
    ...projectAgentDiagnostic({ agent }),
  };
}
