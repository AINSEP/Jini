import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { recordStreamFailure, serverErrorId } from '../error-reference.js';
import type { AGUIEvent, RunAgentInput } from '@ag-ui/core';
import { EventSchemas } from '@ag-ui/core/schemas';
import { readSseFrames } from '../run-events/entry.js';
import { APPROVAL_DELIVERY_UNKNOWN_CODE, carriesApprovalDeliveryUnknown } from '../ag-ui/approval-delivery.js';
import type { AgUiClient } from './ag-ui-transport.js';

/** The fetch agent's own run handle: the common {@link AgUiClient} port, typed with the official event union. */
export interface AgUiFetchAgent extends AgUiClient {
  run(input: RunAgentInput): {
    subscribe(observer: {
      next(event: AGUIEvent): void;
      error(error: unknown): void;
      complete(): void;
    }): Promise<void>;
  };
}

type AgUiRequest = (required: { input: RunAgentInput; signal: AbortSignal }) => Promise<Response>;
type AgUiByteActivity = (required: { byteLength: number }, optional?: Record<string, never>) => void;

const MISSING_STREAM = 'The assistant response had no event stream. Send the message again.';

/** A stream failure that downstream adapters can forward without serializing a private exception. */
export class AgUiFetchFailure extends Error {
  constructor({ message, status }: { message: string; status?: number | undefined }, { source }: { source?: unknown } = {}) {
    super(message);
    this.status = status;
    // The private failure stays behind; only the one known code is carried forward.
    if (carriesApprovalDeliveryUnknown({ value: source })) this.code = APPROVAL_DELIVERY_UNKNOWN_CODE;
    const errorId = serverErrorId(source);
    if (errorId !== undefined) this.errorId = errorId;
  }

  readonly status: number | undefined;
  readonly code?: string;
  /** The server's incident id, for a report to quote. */
  readonly errorId?: string;
}

function publicFetchFailure({ failure, phase, signal }: { failure: unknown; phase: "request" | "body"; signal: AbortSignal },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): Error {
  if (signal.aborted) return new DOMException('Run cancelled', 'AbortError');
  const message = phase === "request" ? 'Could not start the assistant response. Send the message again.'
    : failure instanceof Error && failure.message === MISSING_STREAM ? MISSING_STREAM
    : 'The assistant connection stopped. Send the message again.';
  const safeCopy = recordStreamFailure({ error: failure, message }, { reporter });
  const status = failure instanceof Error && "status" in failure && typeof failure.status === "number" ? failure.status : undefined;
  return new AgUiFetchFailure({ message: safeCopy, status }, { source: failure });
}

/**
 * Read one AG-UI response body into validated events.
 * Byte activity is reported per nonempty network chunk, before SSE framing, so a heartbeat or a
 * half-delivered frame still proves the connection is alive; the host owns what that means (idle
 * timers), while `readSseFrames` and `EventSchemas.parse` stay the sole parser and validator.
 * @complexity O(n) in response bytes.
 */
async function readAgUiResponse({ request, input, signal, observer, onBytes }: {
  request: AgUiRequest;
  input: RunAgentInput;
  signal: AbortSignal;
  observer: Parameters<ReturnType<AgUiFetchAgent['run']>['subscribe']>[0];
  onBytes?: AgUiByteActivity | undefined;
}): Promise<void> {
  const response = await request({ input, signal });
  if (!response.body) throw new Error(MISSING_STREAM);
  const activity = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk.byteLength > 0) onBytes?.({ byteLength: chunk.byteLength });
      controller.enqueue(chunk);
    },
  });
  const body = response.body.pipeThrough(activity, { signal });
  for await (const frame of readSseFrames({ body })) {
    // AG-UI 1.0's validator output types optional fields as `T | undefined` while its generated
    // event types are absent-or-`T`; a parsed event never carries an explicit `undefined`.
    observer.next(EventSchemas.parse(JSON.parse(frame.data)) as AGUIEvent);
  }
}

/**
 * Create a minimal fetch-backed AG-UI agent. The host injects HTTP (`request`), and may inject the
 * controller that owns cancellation and a byte-activity callback for its idle policy.
 */
export function createAgUiFetchAgent({ request }: { request: AgUiRequest }, {
  abortController = new AbortController(),
  onBytes, reporter,
}: { abortController?: AbortController; onBytes?: AgUiByteActivity; reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): AgUiFetchAgent {
  return {
    abortController,
    abortRun: () => abortController.abort(),
    run: (input) => ({
      subscribe(observer) {
        let phase: "request" | "body" = "request";
        const signal = abortController.signal;
        const trackResponse: AgUiRequest = async (facts) => {
          const response = await request(facts);
          phase = "body";
          return response;
        };
        return readAgUiResponse({ request: trackResponse, input, signal, observer, onBytes }).then(
          () => observer.complete(),
          (failure: unknown) => observer.error(publicFetchFailure({ failure, phase, signal }, { reporter })),
        );
      },
    }),
  };
}

/** Only the status, the incident id and the one known delivery code leave a refused response's body. */
async function startFailure(response: Response): Promise<Error> {
  // A body that cannot be read as JSON carries no code; the status still explains the refusal.
  const body: unknown = await response.json().catch((unreadable: unknown) => ({ unreadable }));
  const errorId = serverErrorId(body);
  return Object.assign(new Error('AG-UI run failed to start'), { status: response.status },
    errorId === undefined ? {} : { errorId },
    carriesApprovalDeliveryUnknown({ value: body }) ? { code: APPROVAL_DELIVERY_UNKNOWN_CODE } : {});
}

/** The default agent: POST the run input to one same-origin endpoint and stream the answer. */
export function createAgUiEndpointAgent(
  { endpoint, fetch }: { endpoint: string; fetch: typeof globalThis.fetch },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): AgUiFetchAgent {
  return createAgUiFetchAgent({ request: async ({ input, signal }) => {
    const response = await fetch(endpoint, {
      method: 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw await startFailure(response);
    return response;
  } }, { reporter });
}
