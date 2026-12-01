import { modelReasoningOptions } from '@jini-ai/agent-runtime/model-selection';
import { isConcretePickerModel, pickerModelOptions } from './model-options.js';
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
  | 'defaultModelResolution' | 'models' | 'reasoningOptions' | 'reasoningInModelId' | 'supportsConcreteModelSelection'>;

/** Inventory refreshes invalidate readiness at restart, even when cached picker rows remain.
 * Legacy inventories without model metadata retain runtime-default selection. No I/O or timers.
 * @complexity O(models + efforts) time, O(models) space.
 */
export function resolveChatPaneReadiness({ agent, selection, apiModeConfigured = false }: {
  agent: ReadinessAgent | undefined; selection: ChatPaneAgentSelection; apiModeConfigured?: boolean;
}, _options = {}): ChatPaneReadiness {
  const reason = readinessReason({ agent, selection, apiModeConfigured });
  const status = reason === null ? 'ready' : reason === 'agent-unavailable' || reason === 'no-agent-selected' ? 'unavailable' : 'resolving';
  return { status, reason, selection };
}

function readinessReason({ agent, selection, apiModeConfigured }: {
  agent: ReadinessAgent | undefined; selection: ChatPaneAgentSelection; apiModeConfigured: boolean;
}, _options = {}): ChatPaneReadinessReason | null {
  if (!agent) return apiModeConfigured ? null : 'no-agent-selected';
  if (agent.available === false) return 'agent-unavailable';
  if (apiModeConfigured) return null;
  const modelReason = modelReadinessReason({ agent, selection });
  if (modelReason) return modelReason;
  if (agent.reasoningInModelId) return null;
  const model = pickerModelOptions({ ...agent, id: selection.agentId, name: '' }).find(option => option.id === selection.model);
  const efforts = modelReasoningOptions({ agent, model });
  if (efforts.length && !efforts.some(option => option.id === selection.reasoning)) return 'effort-unresolved';
  return null;
}

function modelReadinessReason({ agent, selection }: {
  agent: ReadinessAgent; selection: ChatPaneAgentSelection;
}, _options = {}): ChatPaneReadinessReason | null {
  if (agent.discoveryPending || catalogMismatch({ agent })) return 'model-resolving';
  if (agent.supportsConcreteModelSelection === false) return 'model-unresolved';
  if (requiresConcreteModel({ agent }) && (!selection.model || !isConcretePickerModel({ id: selection.model }))) return 'model-unresolved';
  return null;
}

function requiresConcreteModel({ agent }: { agent: ReadinessAgent }, _options = {}): boolean {
  return Boolean(agent.modelCatalog || agent.defaultModelResolution || agent.models?.length);
}

function catalogMismatch({ agent }: { agent: ReadinessAgent }, _options = {}): boolean {
  const resolution = agent.defaultModelResolution;
  return resolution?.status === 'resolved' && agent.modelCatalog !== undefined
    && resolution.launchFingerprint !== agent.modelCatalog.launchFingerprint;
}
