import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import type { AssistantHost, Pad } from './ports.js';
import type { TurnState } from './turn.js';
import type { RunToolViews } from './run-tools.js';

/** Host-owned semantic declarations. These ids classify existing tools; they grant nothing. */
export interface EngineCapabilityToolIds {
  readonly attachments?: readonly string[];
  readonly dataCards?: readonly string[];
  readonly externalWebTools?: readonly string[];
}
export interface EngineToolCapability {
  /** Unknown until both the host's classification and the run's captured view are known. */
  readonly state: 'available' | 'unavailable' | 'unknown';
  readonly toolIds: readonly string[];
}
export interface EngineCapabilities {
  readonly engineId: string;
  /** Delivery support, not proof of a connected CLI. Setup consent and launch errors still apply. */
  readonly hostTools: {
    readonly delivery: NonNullable<RuntimeAgentDef['externalMcpInjection']> | null;
    readonly requiresPersonalSetup: boolean;
  };
  readonly attachments: {
    readonly images: NonNullable<RuntimeAgentDef['imageDelivery']> | 'unknown';
    readonly files: EngineToolCapability;
  };
  readonly dataCards: EngineToolCapability;
  readonly externalWebTools: EngineToolCapability;
}
type CapabilityDef = Pick<RuntimeAgentDef, 'id' | 'imageDelivery' | 'externalMcpInjection' | 'mcpPersonalSettings'>;

function toolCapability(
  { supported, declared, visible }: { supported: boolean; declared: readonly string[] | undefined; visible: ReadonlySet<string> | undefined },
  _optional: Pad = {},
): EngineToolCapability {
  if (!supported || declared?.length === 0) return { state: 'unavailable', toolIds: [] };
  if (declared === undefined || visible === undefined) return { state: 'unknown', toolIds: [] };
  const toolIds = [...new Set(declared)].filter(id => visible.has(id));
  return { state: toolIds.length > 0 ? 'available' : 'unavailable', toolIds };
}

/** Describe one engine using its existing delivery declarations and a captured run tool view.
 * No vendor/model inference: a host classifies its own attachment, card and web tools explicitly.
 * Available means discoverable via this bridge; the owning executor still authorizes each call.
 * @complexity O(v + d) time/space for v visible ids and d declared feature ids; no I/O.
 */
export function describeEngineCapabilities(
  { def }: { def: CapabilityDef },
  { toolIds = {}, visibleToolIds }: { toolIds?: EngineCapabilityToolIds; visibleToolIds?: readonly string[] } = {},
): EngineCapabilities {
  const delivery = def.externalMcpInjection ?? null;
  const visible = visibleToolIds === undefined ? undefined : new Set(visibleToolIds);
  const feature = ({ declared }: { declared: readonly string[] | undefined }, _optional: Pad = {}) =>
    toolCapability({ supported: delivery !== null, declared, visible });
  return {
    engineId: def.id, hostTools: { delivery, requiresPersonalSetup: delivery === 'env-passthrough' || def.mcpPersonalSettings === true },
    attachments: { images: def.imageDelivery ?? 'unknown', files: feature({ declared: toolIds.attachments }) },
    dataCards: feature({ declared: toolIds.dataCards }), externalWebTools: feature({ declared: toolIds.externalWebTools }),
  };
}

/** Bind queries to the same live run view that discovery and execution use; never search globally. */
export function bindEngineCapabilities<Scope>(
  { state, runtime, toolViews, toolIds = {} }: {
    state: TurnState<Scope>; runtime: AgentRuntimePort; toolViews: Pick<RunToolViews<Scope>, 'get'>; toolIds?: EngineCapabilityToolIds;
  },
  _optional: Pad = {},
): AssistantHost<Scope>['capabilities'] {
  const declared = { toolIds };
  return ({ agentId }, { runId } = {}) => {
    if (!state.accepting) return null;
    const def = runtime.defs.get({ id: agentId });
    if (!def) return null;
    if (runId === undefined) return describeEngineCapabilities({ def }, declared);
    const run = state.runs.get(runId);
    const view = toolViews.get({ runId });
    if (!run?.visible || run.retired || run.agentId !== agentId || !view) return null;
    return describeEngineCapabilities({ def }, { ...declared, visibleToolIds: view.registry.list({}).map(tool => tool.id) });
  };
}
