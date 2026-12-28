/**
 * @file What the preset asks of an approval-card adapter. Types only, so the package root loads
 * neither the card renderer nor the MCP federation code; `./approval-cards` implements it.
 */
import type { Clock } from '@jini-ai/core/primitives';
import type { ServerRoute } from '@jini-ai/core/contracts/server';
import type { CreateAgentExecutorOptions, RunLifecycle } from '@jini-ai/daemon';
import type { DaemonRouteHost } from '@jini-ai/daemon/http';

/** The two ports `createAgentExecutor` takes. A host driving its own executor spreads these in. */
export type ApprovalCardPorts = Pick<CreateAgentExecutorOptions, 'personalToolApproval' | 'nativeDeleteApproval'>;

/** One daemon's cards: the executor ports that raise them and the route that answers them. */
export interface BoundApprovalCards {
  readonly ports: ApprovalCardPorts;
  routes(required: { readonly host: DaemonRouteHost }): readonly ServerRoute[];
}

export interface ApprovalCardsAdapter {
  /** Called once per daemon. `lifecycle` is read only when a card is raised. */
  bind(required: { readonly lifecycle: () => RunLifecycle; readonly clock: Clock }): BoundApprovalCards;
}
