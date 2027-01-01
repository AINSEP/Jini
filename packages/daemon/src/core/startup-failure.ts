import { fromThrown, type FailureRecord } from '@jini-ai/core/redaction';

/** Preserve structured launch facts with the text chosen by the startup formatter. */
export function startupFailureEvidence({ error, reason, runId, code }: {
  error: unknown; reason: string; runId: string; code: string;
}, _options = {}): { failure: FailureRecord } {
  // Only the host formatter decides which text can leave admission.
  const facts = { ...fromThrown({ error }, { runId, code, redactCards: true }) };
  delete facts.nativeEventText;
  delete facts.stderrTail;
  return { failure: { ...facts, vendorMessage: reason } };
}
