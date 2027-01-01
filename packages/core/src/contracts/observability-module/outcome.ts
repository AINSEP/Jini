export interface RecordedOutcome {
  readonly result: 'succeeded' | 'refused' | 'failed' | 'cancelled' | 'limited' | 'interrupted' | 'no end recorded';
  readonly reasonCode: string;
}

const labels: ReadonlyMap<string, RecordedOutcome['result']> = new Map<string, RecordedOutcome['result']>([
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

export { recordFallback } from '../../errors/idioms.js';
