import { fromThrown, type FailureRecord } from '@jini-ai/core/redaction';

/** Preserve structured launch facts with the text chosen by the startup formatter. */
export function startupFailureEvidence({ error, reason, runId, code }: {
  error: unknown; reason: string; runId: string; code: string;
}, _options = {}): { failure: FailureRecord } {
  // Only the host formatter decides which text can leave admission.
  const { vendorMessage: _message, nativeEventText: _text, stderrTail: _tail, ...facts } = fromThrown({ error }, { runId, code, redactCards: true });
  return { failure: { ...facts, vendorMessage: reason } };
}
