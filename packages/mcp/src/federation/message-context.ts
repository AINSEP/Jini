import { traceIdsFromTraceparent } from '@jini-ai/core/contracts/observability';

export function messageContext(read?: () => string | undefined) {
  try {
    const traceparent = read?.();
    if (traceparent && traceIdsFromTraceparent({ traceparent })) return { traceparent };
  } catch { /* The request still goes ahead. */ }
  return {};
}

/** A configured header can have any casing. Resolve the parent before queueing a message. */
export function messageHeaders(headers: Readonly<Record<string, string>>, read?: () => string | undefined) {
  if (!read) return headers;
  const current = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'traceparent');
  return { ...Object.fromEntries(current), ...messageContext(read) };
}
