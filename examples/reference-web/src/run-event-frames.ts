import { readSseFrames } from '@jini-ai/chat/core/run-events';
import type { RunProtocolEvent } from '@jini-ai/protocol';

/** The playground's JSON run envelope; each consumer interprets its own event kinds. */
export interface RunEventEnvelope { kind: RunProtocolEvent['kind']; payload: unknown }

// The playground drained frames itself before the chat package owned framing and EOF policy:
/** Drains complete records using the playground's existing whitespace and EOF contract.
 * Core owns record decoding; this adapter retains the host's data-colon-only and trimStart
 * grammar, complete-record boundary and EOF policy.
 * @returns The unconsumed tail. JSON errors and consumer errors propagate unchanged.
 */

/** The run events of a daemon event stream, in order; records without one are skipped. Leaving the loop
 * early cancels the stream. Malformed JSON and read errors propagate. */
export async function* readRunEvents({ body }: { body: ReadableStream<Uint8Array> }): AsyncGenerator<RunEventEnvelope> {
  for await (const { data } of readSseFrames({ body })) {
    const event = data.length > 0 ? JSON.parse(data) as RunEventEnvelope | null : null;
    if (event) yield event;
  }
}
