import { validateRuntimeModelSelection } from './core/model-discovery-shared.js';
/**
 * @module models
 * Model-option defaults, explicit selection validation and model-id sanitization.
 */
import type { DetectedAgent } from './types.js';
import type { RuntimeModelOption } from '@jini-ai/core/contracts/agents';

type SelectableAgent = Pick<DetectedAgent, 'id' | 'available' | 'models' | 'modelsSource' | 'reasoningOptions' | 'reasoningInModelId' | 'authStatus' | 'supportsConcreteModelSelection' | 'defaultModelResolution'>;
type SelectionRequest = { agent: SelectableAgent; agentId: string; modelId?: string | undefined; effort?: string | undefined };

/** Refusal for an agent that cannot take this pick at all, before any model lookup. */
function agentReadinessRefusal({ agent, agentId, modelId, effort }: SelectionRequest): string | null {
  // Executable presence is not credential readiness; unknown/unprobed auth fails closed.
  if (agent.authStatus !== 'ok') return `Credentials for '${agentId}' are not ready (${agent.authStatus ?? 'unverified'}). Sign in and rescan the chat picker.`;
  if (agent.supportsConcreteModelSelection === false) return `Agent '${agentId}' cannot pin a concrete starting model.`;
  // A detector's static fallback is useful for display, but is not live evidence of a valid pick.
  if ((modelId || effort) && agent.modelsSource !== 'live') return `Live model catalog for '${agentId}' is unavailable. Rescan the chat picker before choosing a model or effort.`;
  return null;
}

/** Validate an explicit selection against the same discovered inventory the picker displays.
 * Empty model/effort means the runtime default. Refusals include the current choices rather
 * than silently substituting a different model. Pure; O(agents + models + effort options).
 * @example validateRuntimeSelection({ agents, agentId: 'runtime', modelId: 'catalog-model' });
 */
export function validateRuntimeSelection({ agents, agentId, modelId, effort }: {
  agents: readonly SelectableAgent[];
  agentId: string;
  modelId?: string;
  effort?: string;
}, _options = {}): string | null {
  const agent = agents.find(candidate => candidate.id === agentId && candidate.available);
  if (!agent) return `Unknown or unavailable agent '${agentId}'. Available agents: ${agents.filter(candidate => candidate.available).map(candidate => candidate.id).join(', ')}.`;
  const request = { agent, agentId, modelId, effort };
  return agentReadinessRefusal(request) ?? validateRuntimeModelSelection(request);
}

export const DEFAULT_MODEL_OPTION: RuntimeModelOption = {
  id: 'default',
  label: 'Default (CLI config)',
};

// Permit user-typed model ids that didn't appear in either the live
// listing or the static fallback (e.g. the user is on a brand-new model
// the CLI's `models` command hasn't surfaced yet). The CLI gets the value
// as a child-process arg — not a shell string — so injection isn't a
// concern, but we still reject anything that could be misread as a flag
// by a downstream CLI or that contains whitespace / control chars.
export function sanitizeCustomModel({ id }: { id: string | null | undefined }, _optional: Record<string, never> = {}) {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (trimmed.length === 0 || trimmed.length > 200) return null;
  // Catalog capability variants (e.g. Claude's [1m] context window) are native model IDs.
  // argv is never a shell string; keep the existing leading-flag/whitespace/control guards.
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@\[\]-]*$/.test(trimmed)) return null;
  return trimmed;
}
