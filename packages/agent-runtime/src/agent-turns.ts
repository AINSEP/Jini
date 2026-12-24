/** The one owner of "which agent's check goes next". The process slot and the catalog place both ask here.
 * A turn is held only for the length of one `withAgentTurn` call, so it cannot be left behind. */
import { AsyncLocalStorage } from 'node:async_hooks';

/** A launch goes before a detection the host asked to see first. */
export type AgentTurnRank = 'launch' | 'preferred';

interface AgentTurnItem { readonly agentId: string | undefined }

/** Agents a host asked to see first, and the caller's signal, which ends their turns early. */
export interface PreferredAgents {
  agentIds: readonly string[];
  signal?: AbortSignal | undefined;
}

/** The turn the current work runs in. */
interface HeldTurn {
  rank: AgentTurnRank;
  signal: AbortSignal | undefined;
  isHeld: () => boolean;
}

const UNHELD_RANK = 2;

/** The turns held, the agent that started last and the queues to wake. The slots these guard are
 * process-wide, so this module keeps one instance; a test can make its own. */
export class AgentTurns {
  readonly #turnScope = new AsyncLocalStorage<HeldTurn>();
  readonly #agentScope = new AsyncLocalStorage<string | undefined>();
  readonly #holds: Record<AgentTurnRank, Map<string, number>> = { launch: new Map(), preferred: new Map() };
  #waiting = new Set<() => void>();
  #lastStarted: string | undefined;

  /** The agent the current check belongs to. */
  readonly activeAgentId = (): string | undefined => this.#agentScope.getStore();

  /** Tag every check `work` queues with `agentId`, without holding its turn. */
  readonly inAgentScope = <T>({ agentId, work }: { agentId: string | undefined; work: () => T }): T =>
    this.#agentScope.run(agentId, work);

  readonly agentHoldsTurn = ({ agentId }: AgentTurnItem): boolean =>
    agentId !== undefined && (this.#holds.launch.has(agentId) || this.#holds.preferred.has(agentId));

  /** While any turn is held, another agent's check waits. An untagged check may still fill a gap. */
  readonly agentMayStart = ({ agentId }: AgentTurnItem): boolean =>
    agentId === undefined || (!this.#holds.launch.size && !this.#holds.preferred.size) || this.agentHoldsTurn({ agentId });

  #turnRank(agentId: string | undefined): number {
    if (agentId === undefined) return UNHELD_RANK;
    if (this.#holds.launch.has(agentId)) return 0;
    return this.#holds.preferred.has(agentId) ? 1 : UNHELD_RANK;
  }

  /** Index of the waiting item that goes next, or -1 when held turns keep all of them waiting.
   * Order: launch, preferred detection, urgent items, the agent that started last, then first come. */
  readonly nextAgentTurn = <T extends AgentTurnItem>(
    { items }: { items: readonly T[] },
    { urgent = () => false }: { urgent?: (item: T) => boolean } = {},
  ): number => {
    let next = -1;
    let lowest = Number.POSITIVE_INFINITY;
    items.forEach((item, index) => {
      if (!this.agentMayStart(item)) return;
      const stays = item.agentId !== undefined && item.agentId === this.#lastStarted;
      const order = this.#turnRank(item.agentId) * 4 + (urgent(item) ? 0 : 2) + (stays ? 0 : 1);
      if (order < lowest) { lowest = order; next = index; }
    });
    return next;
  };

  readonly noteAgentStarted = ({ agentId }: AgentTurnItem): void => {
    this.#lastStarted = agentId;
  };

  /** Call `wake` once, the next time a turn is taken or ends. */
  readonly whenAgentTurnsChange = (wake: () => void): void => {
    this.#waiting.add(wake);
  };

  #turnsChanged(): void {
    const wake = this.#waiting;
    this.#waiting = new Set();
    for (const run of wake) run();
  }

  #takeTurn(agentId: string, rank: AgentTurnRank): { end: () => void; isHeld: () => boolean } {
    const counts = this.#holds[rank];
    counts.set(agentId, (counts.get(agentId) ?? 0) + 1);
    this.#turnsChanged();
    let held = true;
    const end = () => {
      if (!held) return;
      held = false;
      const left = counts.get(agentId)! - 1;
      if (left) counts.set(agentId, left);
      else counts.delete(agentId);
      this.#turnsChanged();
    };
    return { end, isHeld: () => held };
  }

  /** Run `work` with `agentId`'s checks ahead of every other agent's. The turn ends when `work` settles,
   * or as soon as `signal` aborts, even if a probe it shares with others is still running. */
  readonly withAgentTurn = async <T>(
    { agentId, work }: { agentId: string; work: () => Promise<T> },
    { rank = 'launch', signal }: { rank?: AgentTurnRank; signal?: AbortSignal | undefined } = {},
  ): Promise<T> => {
    if (signal?.aborted) return this.inAgentScope({ agentId, work });
    const { end, isHeld } = this.#takeTurn(agentId, rank);
    signal?.addEventListener('abort', end, { once: true });
    try {
      return await this.#turnScope.run({ rank, signal, isHeld }, () => this.inAgentScope({ agentId, work }));
    } finally {
      signal?.removeEventListener('abort', end);
      end();
    }
  };

  /** One agent's detection job: its checks are tagged, and go ahead of the rest if the host prefers it. */
  readonly inDetectionTurn = <T>(
    { agentId, work }: { agentId: string; work: () => Promise<T> },
    { preferred }: { preferred?: PreferredAgents | undefined } = {},
  ): Promise<T> =>
    preferred?.agentIds.includes(agentId)
      ? this.withAgentTurn({ agentId, work }, { rank: 'preferred', signal: preferred.signal })
      : this.inAgentScope({ agentId, work });

  /** One discovery port call. A definition can use another agent's port, and the turn its caller holds would
   * then block that port's checks for good: inside a held turn the port's agent takes the turn too, at the
   * same rank and under the same signal. Outside one, its checks are only tagged. */
  readonly inDiscoveryTurn = <T>({ agentId, work }: { agentId: string; work: () => Promise<T> }): Promise<T> => {
    const turn = this.#turnScope.getStore();
    return turn?.isHeld() ? this.withAgentTurn({ agentId, work }, turn) : this.inAgentScope({ agentId, work });
  };
}

export function createAgentTurns(_input: Record<string, never>, _options: Record<string, never> = {}): AgentTurns {
  return new AgentTurns();
}

export const {
  activeAgentId, inAgentScope, agentHoldsTurn, agentMayStart, nextAgentTurn, noteAgentStarted,
  whenAgentTurnsChange, withAgentTurn, inDetectionTurn, inDiscoveryTurn,
} = createAgentTurns({});
