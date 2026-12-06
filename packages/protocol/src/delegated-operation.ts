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
  return readMatchingReceipt({ receipt: record.value, operationId });
}

function readMatchingReceipt(
  { receipt, operationId }: { receipt: Record<string, unknown>; operationId: string },
): DelegatedOperationReceipt | undefined {
  switch (receipt.status) {
    case 'completed': return { status: 'completed', operationId, ...(receipt.output === undefined ? {} : { output: receipt.output }) };
    case 'pending': return receipt.started === false ? { status: 'pending', operationId, started: false } : undefined;
    case 'denied': return { status: 'denied', operationId, ...(typeof receipt.reason === 'string' ? { reason: receipt.reason } : {}) };
    default: return undefined;
  }
}
