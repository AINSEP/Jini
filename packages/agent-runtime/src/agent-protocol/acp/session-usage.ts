import { asObject } from './json.js';
import type { AcpSessionEffects, AcpSessionState } from './session-types.js';
import type { UnknownRecord } from './types.js';

function isTokenCount({ value }: { value: unknown }): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function sessionCost({ value }: { value: unknown }): { amount: number; currency: string } | null {
  const cost = asObject({ value });
  if (!cost || typeof cost.amount !== 'number' || !Number.isFinite(cost.amount) || cost.amount < 0) return null;
  if (typeof cost.currency !== 'string' || !cost.currency.trim()) return null;
  return { amount: cost.amount, currency: cost.currency };
}

/** Preserve session snapshots without charging them again as per-turn usage.
 * ACP used/size describe the current context, not billable input/output tokens;
 * cost is cumulative and its unit is not necessarily USD. O(1), no retained state.
 */
export function handleUsageUpdate({ state, effects, update }: {
  state: Pick<AcpSessionState, 'durableSessionId' | 'sessionId'>;
  effects: Pick<AcpSessionEffects, 'send'>;
  update: UnknownRecord;
}): void {
  if (!isTokenCount({ value: update.used }) || !isTokenCount({ value: update.size })) return;
  const cost = sessionCost({ value: update.cost });
  const sessionId = state.durableSessionId ?? state.sessionId;
  effects.send({ event: 'agent', payload: {
    type: 'usage', usage: null,
    contextWindow: { used: update.used, size: update.size },
    ...(cost ? { sessionCost: cost } : {}),
    ...(cost?.currency === 'USD' && sessionId ? { cumulativeCostUsd: cost.amount, costSessionId: sessionId } : {}),
  } });
}
