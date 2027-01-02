import { readSseFrames } from '@jini-ai/chat/core/run-events';
import type { RunProtocolEvent } from '@jini-ai/protocol';

/** One record of the daemon's run stream, before its payload is trusted to match its kind. */
export interface RunEventEnvelope { kind: RunProtocolEvent['kind']; payload: unknown }

/** The run events of a daemon event stream, in order; records without one are skipped. Leaving the loop
 * early cancels the stream. Malformed JSON and read errors propagate. */
export async function* readRunEvents({ body }: { body: ReadableStream<Uint8Array> }): AsyncGenerator<RunEventEnvelope> {
  for await (const { data } of readSseFrames({ body })) {
    const event = data.length > 0 ? JSON.parse(data) as RunEventEnvelope | null : null;
    if (event) yield event;
  }
}
