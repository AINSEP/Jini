import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { traceIdsFromTraceparent } from '@jini-ai/core/contracts/observability';

export function messageContext(read?: () => string | undefined): { traceparent?: string } {
  /* The request still goes ahead. */
  return readTrackerValue({ read: () => {
    const traceparent = read?.();
    return traceparent && traceIdsFromTraceparent({ traceparent }) ? { traceparent } : {};
  } }) ?? {};
}

/** A configured header can have any casing. Resolve the parent before queueing a message. */
export function messageHeaders(headers: Readonly<Record<string, string>>, read?: () => string | undefined): { traceparent?: string } {
  if (!read) return headers;
  const current = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'traceparent');
  return { ...Object.fromEntries(current), ...messageContext(read) };
}
