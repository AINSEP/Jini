import { traceIdsFromTraceparent } from '@jini-ai/core/contracts/observability';

export function messageContext(read?: () => string | undefined) {
  try {
    const traceparent = read?.();
    if (traceparent && traceIdsFromTraceparent({ traceparent })) return { traceparent };
  } catch { /* The request still goes ahead. */ }
  return {};
}
