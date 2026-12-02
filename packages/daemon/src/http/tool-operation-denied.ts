import { err, type Result } from '@jini-ai/core/contracts/server';
import { createApiError } from '@jini-ai/protocol';

export function toolOperationDenied({ status }: { readonly status: 'denied' | 'confirmation-denied' }, _optional: Record<string, never> = {}): Result<never> {
  const reason = status === 'denied' ? 'by policy' : 'during confirmation';
  return err({ error: createApiError({ code: 'TOOL_OPERATION_DENIED', message: `this operation was denied ${reason}` }) });
}
