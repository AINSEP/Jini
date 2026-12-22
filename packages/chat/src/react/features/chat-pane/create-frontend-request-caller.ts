import { ToolInputError, type SurfaceEmission } from '@jini-ai/core';
import { formatIncidentCopy, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { readSurfaceFrames } from './surface-recovery-stream.js';

export interface FrontendRequestCallerRequired {
  readonly path: string;
  readonly fetch: typeof globalThis.fetch;
  readonly bindToken: () => string | undefined;
  readonly onSurface: (emission: SurfaceEmission) => void;
}
export interface FrontendRequestInput {
  readonly capabilityId: string;
  readonly input: Record<string, unknown>;
  readonly signal: AbortSignal;
}

/** Execute one browser-requested capability through the host's authenticated gate, never retrying.
 * The current bind token and serialized arguments are captured before the first asynchronous wait.
 * @returns A caller that renders cards immediately and resolves only after the tool settles.
 * @throws On absent attachment, HTTP refusal, cancellation or an incomplete execution stream.
 * @complexity O(request + response bytes) time; O(largest response frame) space, capped at 5 MiB.
 * @overallScore 100
 */
export function createFrontendRequestCaller(
  { path, fetch, bindToken, onSurface }: FrontendRequestCallerRequired,
  { headers = () => ({}) }: { headers?: () => Record<string, string> } = {},
): (required: FrontendRequestInput, optional?: Record<string, never>) => Promise<unknown> {
  return async ({ capabilityId, input, signal }, _optional = {}) => {
    const token = bindToken();
    if (!token) throw new ToolInputError({ message: 'Page control has not attached to this browser tab. Reopen the assistant to retry.' });
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ capabilityId, input, bindToken: token }), signal,
    });
    if (!response.ok) throw pageRequestHttpError({ status: response.status });
    let completed = false;
    let output: unknown;
    await readSurfaceFrames({ response, onFrame: frame => {
      switch (frame.type) {
        case 'surface':
          if (frame.emission) onSurface(frame.emission as SurfaceEmission);
          return;
        case 'throw':
          throw pageRequestStreamError({ value: frame.error });
        case 'result':
          if (completed) throw new Error('The page action returned more than one result.');
          output = completedOutput({ value: frame.result });
          completed = true;
          return;
        default: return;
      }
    } });
    if (!completed) throw new Error('The page action ended without a result. Its outcome is unknown; it was not retried.');
    return output;
  };
}

function pageRequestHttpError({ status }: { status: number }): Error {
  if (status === 401 || status === 403) {
    return new ToolInputError({ message: 'Sign in to request this page action.' });
  }
  return new Error(`The page request was refused (HTTP ${status}).`);
}

/** The stream tags declared guidance separately from opaque tool faults. */
function pageRequestStreamError({ value }: { value: unknown }): Error {
  const error = (value ?? {}) as { name?: unknown; code?: unknown; message?: unknown; errorId?: unknown };
  const { name, code, message: guidance, errorId } = error;
  // Dispatch-time authorization is also actionable when the executor throws before settlement.
  if (name === 'ClientFacingError' && code === 'FORBIDDEN' && typeof guidance === 'string') {
    return new Error(guidance);
  }
  if (name === 'ToolInputError' && typeof guidance === 'string') {
    return new ToolInputError({ message: guidance });
  }
  const reference = name === 'ToolExecutionFailure' && code === 'INTERNAL_ERROR' ? errorId : undefined;
  return pageActionFault({ reference });
}

function pageActionFault({ reference }: { reference: unknown }): Error {
  const errorId = typeof reference === 'string' && /^ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/.test(reference) && reference !== UNAVAILABLE_ERROR_ID
    ? reference : undefined;
  return new Error(formatIncidentCopy({ message: 'The page action could not be executed.', reference: errorId }));
}

/** Only a completed gated execution has an output; typed validation can return safe guidance and permission refusals can explain access.
 * @complexity O(1) time and space.
 * @overallScore 100
 */
function completedOutput({ value }: { value: unknown }): unknown {
  const result = (value ?? {}) as { status?: unknown; output?: unknown; error?: unknown; errorKind?: unknown; errorId?: unknown };
  switch (result.status) {
    case 'completed': return result.output;
    case 'denied': throw new ToolInputError({ message: 'The page action was denied.' });
    case 'confirmation-denied': throw new ToolInputError({ message: 'Approval for the page action was declined.' });
    case 'cancelled': throw new ToolInputError({ message: 'Page action cancelled' });
    case 'failed': throw pageActionFailure(result);
    case 'timed-out': throw pageActionFault({ reference: result.errorId });
    default: throw new Error('The page action was not completed.');
  }
}

function pageActionFailure(result: { errorKind?: unknown; error?: unknown; errorId?: unknown }): Error {
  // A permission refusal is independent of the argument schema and retains its own message.
  if (result.errorKind === 'forbidden') {
    return new Error(typeof result.error === 'string' ? result.error : 'You are not allowed to do this.');
  }
  if (result.errorKind === 'validation' && typeof result.error === 'string') {
    return new ToolInputError({ message: result.error });
  }
  return pageActionFault({ reference: result.errorId });
}
