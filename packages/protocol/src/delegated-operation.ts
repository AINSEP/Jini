import { isRecord } from './is-record.js';

/** Host operation outcome, distinct from whether the tool callback itself settled. */
export type DelegatedOperationReceipt =
  | { readonly status: 'completed'; readonly operationId: string; readonly output?: unknown }
  | { readonly status: 'pending'; readonly operationId: string; readonly started: false }
  | { readonly status: 'denied'; readonly operationId: string; readonly reason?: string };

/** Read only a receipt for the expected operation, without forwarding extra fields such as a card. */
export function readDelegatedOperationReceipt(
  { value, operationId }: { value: unknown; operationId: string },
): DelegatedOperationReceipt | undefined {
  const record = { value };
  if (!isRecord(record) || record.value.operationId !== operationId) return undefined;
  switch (record.value.status) {
    case 'completed': return { status: 'completed', operationId, ...(record.value.output === undefined ? {} : { output: record.value.output }) };
    case 'pending': return record.value.started === false ? { status: 'pending', operationId, started: false } : undefined;
    case 'denied': return { status: 'denied', operationId, ...(typeof record.value.reason === 'string' ? { reason: record.value.reason } : {}) };
    default: return undefined;
  }
}
