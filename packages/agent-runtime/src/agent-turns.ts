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
const turnScope = new AsyncLocalStorage<HeldTurn>();
const agentScope = new AsyncLocalStorage<string | undefined>();
const holds: Record<AgentTurnRank, Map<string, number>> = { launch: new Map(), preferred: new Map() };
let waiting = new Set<() => void>();
let lastStarted: string | undefined;

/** The agent the current check belongs to. */
export function activeAgentId(): string | undefined {
  return agentScope.getStore();
}

/** Tag every check `work` queues with `agentId`, without holding its turn. */
export function inAgentScope<T>({ agentId, work }: { agentId: string | undefined; work: () => T }): T {
  return agentScope.run(agentId, work);
}

export function agentHoldsTurn({ agentId }: AgentTurnItem): boolean {
  return agentId !== undefined && (holds.launch.has(agentId) || holds.preferred.has(agentId));
}

/** While any turn is held, another agent's check waits. An untagged check may still fill a gap. */
export function agentMayStart({ agentId }: AgentTurnItem): boolean {
  return agentId === undefined || (!holds.launch.size && !holds.preferred.size) || agentHoldsTurn({ agentId });
}

function turnRank(agentId: string | undefined): number {
  if (agentId === undefined) return UNHELD_RANK;
  if (holds.launch.has(agentId)) return 0;
  return holds.preferred.has(agentId) ? 1 : UNHELD_RANK;
}

/** Index of the waiting item that goes next, or -1 when held turns keep all of them waiting.
 * Order: launch, preferred detection, urgent items, the agent that started last, then first come. */
export function nextAgentTurn<T extends AgentTurnItem>(
  { items }: { items: readonly T[] },
  { urgent = () => false }: { urgent?: (item: T) => boolean } = {},
): number {
  let next = -1;
  let lowest = Number.POSITIVE_INFINITY;
  items.forEach((item, index) => {
    if (!agentMayStart(item)) return;
    const stays = item.agentId !== undefined && item.agentId === lastStarted;
    const order = turnRank(item.agentId) * 4 + (urgent(item) ? 0 : 2) + (stays ? 0 : 1);
    if (order < lowest) { lowest = order; next = index; }
  });
  return next;
}

export function noteAgentStarted({ agentId }: AgentTurnItem): void {
  lastStarted = agentId;
}

/** Call `wake` once, the next time a turn is taken or ends. */
export function whenAgentTurnsChange(wake: () => void): void {
  waiting.add(wake);
}

function turnsChanged(): void {
  const wake = waiting;
  waiting = new Set();
  for (const run of wake) run();
}

function takeTurn(agentId: string, rank: AgentTurnRank): { end: () => void; isHeld: () => boolean } {
  const counts = holds[rank];
  counts.set(agentId, (counts.get(agentId) ?? 0) + 1);
  turnsChanged();
  let held = true;
  const end = () => {
    if (!held) return;
    held = false;
    const left = counts.get(agentId)! - 1;
    if (left) counts.set(agentId, left);
    else counts.delete(agentId);
    turnsChanged();
  };
  return { end, isHeld: () => held };
}

/** Run `work` with `agentId`'s checks ahead of every other agent's. The turn ends when `work` settles,
 * or as soon as `signal` aborts, even if a probe it shares with others is still running. */
export async function withAgentTurn<T>(
  { agentId, work }: { agentId: string; work: () => Promise<T> },
  { rank = 'launch', signal }: { rank?: AgentTurnRank; signal?: AbortSignal | undefined } = {},
): Promise<T> {
  if (signal?.aborted) return inAgentScope({ agentId, work });
  const { end, isHeld } = takeTurn(agentId, rank);
  signal?.addEventListener('abort', end, { once: true });
  try {
    return await turnScope.run({ rank, signal, isHeld }, () => inAgentScope({ agentId, work }));
  } finally {
    signal?.removeEventListener('abort', end);
    end();
  }
}

/** One agent's detection job: its checks are tagged, and go ahead of the rest if the host prefers it. */
export function inDetectionTurn<T>(
  { agentId, work }: { agentId: string; work: () => Promise<T> },
  { preferred }: { preferred?: PreferredAgents | undefined } = {},
): Promise<T> {
  return preferred?.agentIds.includes(agentId)
    ? withAgentTurn({ agentId, work }, { rank: 'preferred', signal: preferred.signal })
    : inAgentScope({ agentId, work });
}

/** One discovery port call. A definition can use another agent's port, and the turn its caller holds would
 * then block that port's checks for good: inside a held turn the port's agent takes the turn too, at the
 * same rank and under the same signal. Outside one, its checks are only tagged. */
export function inDiscoveryTurn<T>({ agentId, work }: { agentId: string; work: () => Promise<T> }): Promise<T> {
  const turn = turnScope.getStore();
  return turn?.isHeld() ? withAgentTurn({ agentId, work }, turn) : inAgentScope({ agentId, work });
}
