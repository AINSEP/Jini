import { sendsBeforeCatalog } from './readiness.js';
import { isSelectableAgent, resolveChatPaneSelection } from './rules.js';
import type { ChatPaneAgent, ChatPaneAgentSelection } from './types.js';

/** The selection the pane shows and sends. The requested one is kept as it is while its agent is still
 * missing from a partial inventory, or while it can be sent before the agent's catalog settles.
 * Otherwise the inventory normalizes it. @complexity O(agents + models). */
export function paneSelectionFor({ agents, requested, agentsLoading }: {
  agents: readonly ChatPaneAgent[]; requested: ChatPaneAgentSelection; agentsLoading: boolean | undefined;
}): ChatPaneAgentSelection {
  const agent = agents.find((row) => row.id === requested.agentId && isSelectableAgent(row));
  // A partial inventory is not proof the requested agent is gone: keep the request until the
  // list settles, or the fallback would overwrite the user's saved choice.
  const awaited = !agent && Boolean(agentsLoading && requested.agentId && agents.length);
  const kept = awaited || (agent && sendsBeforeCatalog({ agent, selection: requested, requestedModel: requested.model }));
  return kept ? requested : resolveChatPaneSelection({ agents, requested });
}

/** A user's pick. While the picked agent's catalog is pending, nothing is filled in from its provisional
 * rows, so picking the agent alone stores no model. A pick that names a model is kept as sent, including
 * an effort pick, which names the model then shown: the user chose that effort for that model. */
export function pickedSelection({ agents, requested }: {
  agents: readonly ChatPaneAgent[]; requested: ChatPaneAgentSelection;
}): ChatPaneAgentSelection {
  const pending = agents.some((row) => row.id === requested.agentId && row.discoveryPending && isSelectableAgent(row));
  return pending ? requested : resolveChatPaneSelection({ agents, requested });
}

/** The model the user saved or picked for the agent in use, before any inventory filled one in. */
export function requestedModelFor({ requested, selection }: {
  requested: ChatPaneAgentSelection; selection: ChatPaneAgentSelection;
}): string | undefined {
  return requested.agentId === selection.agentId ? requested.model : undefined;
}
