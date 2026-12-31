import type { ToolAttempt } from './scenario.js';

interface Attempt extends ToolAttempt {
  runId: string;
  toolCallId: string;
  cardId?: string;
}
type Reader = (runIds: ReadonlySet<string>) => Promise<readonly Attempt[]>;

/** Keep distinct phases, with trace evidence preferred over duplicate metric rows. */
export function createEvalAttemptReader({ traces, metrics }: { traces: Reader; metrics: Reader }, _options = {}) {
  return async (runIds: ReadonlySet<string>): Promise<Attempt[]> => {
    const [events, counts] = await Promise.all([traces(runIds), metrics(runIds)]);
    const merged = new Map<string, Attempt>();
    for (const row of [...events, ...counts]) {
      if (!runIds.has(row.runId)) continue;
      const key = JSON.stringify([row.runId, row.toolCallId, row.phase]);
      const existing = merged.get(key);
      merged.set(key, existing ? { ...row, ...existing } : row);
    }
    return [...merged.values()];
  };
}

/** Never infer a match from display text shared by multiple approval cards. */
export function matchEvalCardEvidence<T extends { cardId?: string }>({ id, evidence }: {
  id: string; evidence: readonly T[];
}, _options = {}): T[] {
  return evidence.filter(row => row.cardId === id);
}
