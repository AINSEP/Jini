import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { SqliteTraceStore } from './store.js';

/** The AI trace sink over the plugin's own file. `capture` is the policy requested from the recorder;
 * error text is asked for separately, so a failure keeps its message at every capture level. */
export function createSqliteAiTraceSink(required: { readonly store: SqliteTraceStore }, _optional: Record<string, never> = {}): AiTraceSink {
  const { store } = required;
  return {
    capture: store.capture,
    keepsErrorText: store.errorText === 'redacted',
    record: (event) => store.recordAiTrace({ event }),
    finishInterrupted: (event) => store.finishInterrupted?.(event),
    turnStarted: input => store.turnStarted(input),
    // Same admission and masking as a finished call; the result later updates this row.
    toolStarted: event => store.recordAiTrace({ event }),
    recordPayload: (input) => store.recordTurnPayload(input),
    flush: () => store.flush({}),
    // The provider's dispose closes the same store; closing twice is a no-op.
    shutdown: () => store.close({}),
  };
}
