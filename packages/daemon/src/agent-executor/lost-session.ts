import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { fromChildExit } from '@jini-ai/core/redaction';
import { stripControlSequences } from '@jini-ai/core/text';
import type { RunErrorPayload } from '@jini-ai/protocol';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { createRunEventQueue } from './event-io.js';

/** A lost session fails at startup, so its line is always within this much of the newest stderr. */
const STDERR_WINDOW_CHARS = 4096;

export interface LostSessionWatch {
  /** Passes stderr through to `listener`, keeping a bounded copy to classify at close. */
  observeStderr<Listener extends (chunk: Buffer | string) => void>(listener: Listener): Listener;
  /** Adds `details.kind: 'resume_failed'` to an error the CLI reported as a lost session. */
  tag(payload: RunErrorPayload): RunErrorPayload;
  /** The error to emit when only stderr reported the loss; `undefined` otherwise. */
  closeError(exit: { exitCode: number | null; signal: NodeJS.Signals | null }): RunErrorPayload | undefined;
}

/** Same `details` shape as the ACP adapter's failed restore, so hosts handle one kind. */
function withResumeFailed(payload: RunErrorPayload, sessionId: string): RunErrorPayload {
  const cause = payload.error?.details;
  return { ...payload, error: {
    code: 'AGENT_EXECUTION_FAILED', message: payload.message, retryable: false,
    ...payload.error,
    details: { kind: 'resume_failed', sessionId, ...(cause === undefined ? {} : { cause }) },
  } };
}

/**
 * Applies a def's `isLostSessionError` to one child's error output. It never sees assistant text,
 * and does nothing on a run that resumed no session. Retrying stays the host's decision.
 * @complexity O(n) per classified text; stderr is bounded to {@link STDERR_WINDOW_CHARS}.
 */
export function createLostSessionWatch(
  { def }: { def: RuntimeAgentDef }, { resumeSessionId }: { resumeSessionId?: string | null | undefined } = {},
): LostSessionWatch {
  const sessionId = resumeSessionId ?? '';
  let stderr = '';
  let reported = false;
  const lostLine = (text: string): string | undefined => {
    // A fresh run has no session to lose, whatever its output says.
    if (!sessionId) return undefined;
    return text.split('\n').map(line => stripControlSequences({ text: line }).trim())
      .find(line => def.isLostSessionError?.({ line, sessionId }) === true);
  };
  return {
    observeStderr: <Listener extends (chunk: Buffer | string) => void>(listener: Listener): Listener => {
      const observed = (chunk: Buffer | string): void => {
        stderr = (stderr + String(chunk)).slice(-STDERR_WINDOW_CHARS);
        listener(chunk);
      };
      // Keep the listener's own members: the close path calls its `flush`.
      return Object.assign(observed, listener) as unknown as Listener;
    },
    tag(payload) {
      if (lostLine(payload.message) === undefined) return payload;
      reported = true;
      return withResumeFailed(payload, sessionId);
    },
    closeError(exit) {
      // A parsed error frame already carried the kind; a second error could hide it in a host.
      if (reported) return undefined;
      const line = lostLine(stderr);
      if (line === undefined) return undefined;
      // Keep the CLI's text and the exit-derived failure code the run would have ended with.
      return withResumeFailed({ message: line, messageIsOutput: true, failure: fromChildExit({ ...exit, vendorMessage: line }) }, sessionId);
    },
  };
}

/** Queues the stderr-only lost-session error ahead of the run's terminal `end`. */
export async function reportLostSession(
  { lostSession, status, bridge, queue, lifecycle, runId }: {
    lostSession: LostSessionWatch; status: string; bridge: { bridgeUnavailable: boolean };
    queue: ReturnType<typeof createRunEventQueue>; lifecycle: RunLifecycle; runId: string;
  },
  { code, signal }: { code: number | null; signal: NodeJS.Signals | null },
): Promise<void> {
  // Only a failed run can have lost its session; a bridge failure already has its own error.
  if (status !== 'failed' || bridge.bridgeUnavailable) return;
  const data = lostSession.closeError({ exitCode: code, signal });
  if (data === undefined) return;
  queue.enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'error', data } }));
  await queue.getTail();
}
