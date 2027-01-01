import { isOpenCodeAgent } from '@jini-ai/core/contracts/agents';
import { isConcretePickerModel, modelReasoningOptions, pickerModelOptions } from './model-options.js';
import type { ChatPaneAgent, ChatPaneAgentSelection } from './types.js';

export type ChatPaneReadinessReason = 'no-agent-selected' | 'agent-unavailable'
  | 'model-resolving' | 'model-unresolved' | 'effort-unresolved';
export interface ChatPaneReadiness {
  readonly status: 'ready' | 'resolving' | 'unavailable';
  /** The same normalized model/effort selection passed to the existing run context. */
  readonly selection: ChatPaneAgentSelection;
  readonly reason: ChatPaneReadinessReason | null;
}
export type ReadinessAgent = Pick<ChatPaneAgent, 'available' | 'discoveryPending' | 'modelCatalog'
  | 'defaultModelResolution' | 'requireExplicitModelChoice' | 'models' | 'reasoningOptions' | 'reasoningInModelId' | 'supportsConcreteModelSelection'>;

/** Inventory refreshes invalidate readiness at restart, even when cached picker rows remain.
 * Legacy inventories without model metadata retain runtime-default selection. No I/O or timers.
 * @complexity O(models + efforts) time, O(models) space.
 */
export function resolveChatPaneReadiness({ agent, selection, apiModeConfigured = false, requestedModel }: {
  agent: ReadinessAgent | undefined; selection: ChatPaneAgentSelection; apiModeConfigured?: boolean;
  /** The model the user saved or picked for this agent, before any inventory filled one in.
   *  With it, Send does not wait for a pending catalog. */
  requestedModel?: string | undefined;
}, _options = {}): ChatPaneReadiness {
  const reason = readinessReason({ agent, selection, apiModeConfigured, requestedModel });
  const status = reason === null ? 'ready' : reason === 'agent-unavailable' || reason === 'no-agent-selected' ? 'unavailable' : 'resolving';
  return { status, reason, selection };
}

function readinessReason({ agent, selection, apiModeConfigured, requestedModel }: {
  agent: ReadinessAgent | undefined; selection: ChatPaneAgentSelection; apiModeConfigured: boolean; requestedModel: string | undefined;
}, _options = {}): ChatPaneReadinessReason | null {
  if (!agent) return apiModeConfigured ? null : 'no-agent-selected';
  if (agent.available === false) return 'agent-unavailable';
  if (apiModeConfigured || sendsBeforeCatalog({ agent, selection, requestedModel })) return null;
  return modelReadinessReason({ agent, selection }) ?? effortReadinessReason({ agent, selection });
}

/** A saved or picked model needs no catalog: the launch resolves it against the CLI itself, so Send does
 * not wait for a pending one. Provisional rows lack effort levels, so the effort is not checked either.
 * @complexity O(1).
 */
export function sendsBeforeCatalog({ agent, selection, requestedModel }: {
  agent: ReadinessAgent; selection: ChatPaneAgentSelection; requestedModel: string | undefined;
}): boolean {
  if (!agent.discoveryPending || agent.available !== true) return false;
  if (agent.supportsConcreteModelSelection === false || catalogMismatch({ agent })) return false;
  return requestedModel !== undefined && selection.model === requestedModel && isConcretePickerModel({ id: requestedModel });
}

function effortReadinessReason({ agent, selection }: {
  agent: ReadinessAgent; selection: ChatPaneAgentSelection;
}, _options = {}): ChatPaneReadinessReason | null {
  if (agent.reasoningInModelId) return null;
  const model = pickerModelOptions(agent).find(option => option.id === selection.model);
  const efforts = modelReasoningOptions({ agent, model });
  if (efforts.length && !efforts.some(option => option.id === selection.reasoning)) return 'effort-unresolved';
  return null;
}

function modelReadinessReason({ agent, selection }: {
  agent: ReadinessAgent; selection: ChatPaneAgentSelection;
}, _options = {}): ChatPaneReadinessReason | null {
  if (agentAwaitsCatalog(agent)) return 'model-resolving';
  if (agent.supportsConcreteModelSelection === false) return 'model-unresolved';
  if (hasResolvedOpenCodeDefault(agent, selection)) return null;
  if (requiresConcreteModel({ agent }) && (!selection.model || !isConcretePickerModel({ id: selection.model }))) return 'model-unresolved';
  return null;
}

/** Whether the agent's model catalog is still settling: discovery pending, or its resolved default was
 * launched against a different catalog fingerprint (a daemon restart left a stale inventory behind).
 * Both clear only when a fresh inventory arrives, so the inventory hook retries on this predicate.
 * @complexity O(1).
 */
export function agentAwaitsCatalog(agent: ReadinessAgent): boolean {
  return Boolean(agent.discoveryPending) || catalogMismatch({ agent });
}

function requiresConcreteModel({ agent }: { agent: ReadinessAgent }, _options = {}): boolean {
  return Boolean(agent.requireExplicitModelChoice || agent.modelCatalog || agent.defaultModelResolution || agent.models?.length);
}

function catalogMismatch({ agent }: { agent: ReadinessAgent }, _options = {}): boolean {
  const resolution = agent.defaultModelResolution;
  return resolution?.status === 'resolved' && agent.modelCatalog !== undefined
    && resolution.launchFingerprint !== agent.modelCatalog.launchFingerprint;
}

function hasResolvedOpenCodeDefault(agent: ReadinessAgent, selection: ChatPaneAgentSelection) {
  return isOpenCodeAgent(selection.agentId) && !selection.model && agent.defaultModelResolution?.status === 'resolved';
}
