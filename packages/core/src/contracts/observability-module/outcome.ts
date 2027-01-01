import { settleTracker } from '../../errors/idioms.js';
export interface RecordedOutcome {
  readonly result: 'succeeded' | 'refused' | 'failed' | 'cancelled' | 'limited' | 'interrupted' | 'no end recorded';
  readonly reasonCode: string;
}

const labels: ReadonlyMap<string, RecordedOutcome['result']> = new Map([
  ['error', 'failed'], ['failed', 'failed'], ['denied', 'refused'], ['refused', 'refused'],
  ['canceled', 'cancelled'], ['cancelled', 'cancelled'], ['interrupted', 'interrupted'],
  ['limited', 'limited'], ['quota_exceeded', 'limited'], ['rate_limited', 'limited'],
]);

function httpResult(status: number, failed: boolean): RecordedOutcome['result'] {
  if (status === 429) return 'limited';
  if (status >= 500) return 'failed';
  if (status >= 400) return 'refused';
  return failed ? 'failed' : 'succeeded';
}

function resultForCode(code: string | undefined, label: string) {
  if (code === 'RUN_INTERRUPTED') return 'interrupted';
  return labels.get(code?.toLowerCase() ?? '') ?? labels.get(label);
}

/** Interpret legacy labels without changing the recorded status or inventing an end. */
export function recordedOutcome(input: {
  outcome?: unknown; failed?: boolean; missing?: boolean; code?: unknown;
}): RecordedOutcome {
  if (input.missing) return { result: 'no end recorded', reasonCode: 'NO_END_RECORDED' };
  const label = typeof input.outcome === 'string' ? input.outcome.toLowerCase() : '';
  if (/^[1-5]\d\d$/.test(label)) return { result: httpResult(Number(label), !!input.failed), reasonCode: 'HTTP_' + label };
  const code = typeof input.code === 'string' && /^[a-z0-9_.:-]{1,64}$/i.test(input.code) ? input.code : undefined;
  const known = resultForCode(code, label);
  const result = known ?? (input.failed ? 'failed' : 'succeeded');
  return { result, reasonCode: code ?? result.toUpperCase() };
}

/** Describe a choice the caller already made. Only delivery failures are contained here. */
export function recordFallback(input: {
  port: Partial<Pick<import('../observability.js').ObservabilityPort, 'reportError'>> | undefined;
  wanted: string; used: string; reasonCode: string; error: unknown;
}): void {
  /* The caller owns both the failure and the fallback. */
  settleTracker({ end: () => {
    const { wanted, used, reasonCode, error } = input;
    return input.port?.reportError?.({ error, context: {
      operation: 'fallback', level: 'warning', attributes: { wanted, used, reasonCode },
    } });
  } });
}
