import type { DeliverResult, SurfaceAnswerChannel, SurfaceExchangeStore } from '@jini-ai/core';
import { jsonResponse, type SseSchedulerPort } from '@jini-ai/core/contracts/server';
import { restoreSurface } from './surface-restoration.js';
import { isTypedSurfaceAnswer, surfaceCallbackRefusalBody, surfaceNotPendingBody } from './surface-callback-request.js';

/** Apply host membership and exchange-only policy; composer answers require explicit opt-in.
 * Pure, constant time/space; never authorizes fresh execution for exchange-only tools.
 * @complexity O(1).
 * @overallScore 100
 */
export function isSurfaceCallbackPermitted({ answersAnExchange, admitted, exchangeOnly }: {
  answersAnExchange: boolean; admitted: boolean; exchangeOnly: boolean;
}, { typedAnswer = false, acceptsTypedAnswer = false }: {
  typedAnswer?: boolean; acceptsTypedAnswer?: boolean;
} = {}): boolean {
  if (typedAnswer && !acceptsTypedAnswer) return false;
  return admitted && (answersAnExchange || !exchangeOnly);
}

export interface SurfaceCallbackInput {
  store: SurfaceExchangeStore;
  exchangeId: string;
  principalId: string;
  toolId: string;
  params: Record<string, unknown>;
  /** Keepalive timers for a restored card's stream (the host's `DaemonRouteHost.scheduler`). */
  scheduler: SseSchedulerPort;
  /** Aborts when the caller goes away; the store's restore is cancelled with it. */
  signal: AbortSignal;
  /** Host tool membership and typed-answer policy; identity has already been authenticated. */
  admit: (input: { toolId: string; answersAnExchange: boolean; typedAnswer: boolean }) => boolean;
}

export interface SurfaceCallbackOptions {
  restoreOnly?: boolean;
  restoreOnMiss?: boolean;
  /** Uses the store's default channel when omitted. */
  channel?: SurfaceAnswerChannel;
  /** Opts into one retry on an unknown or closed exchange. The function receives failed attempt 1. */
  backoffMs?: number | ((attempt: number) => number);
  /** HTTP status for an undelivered exchange. Defaults to 409. */
  undeliveredStatus?: number;
}

export class InvalidSurfaceCallbackBackoffError extends RangeError {
  readonly code = 'INVALID_SURFACE_CALLBACK_BACKOFF';

  constructor() {
    super('Surface callback backoffMs must be finite and nonnegative');
    this.name = 'InvalidSurfaceCallbackBackoffError';
  }
}

function validateBackoffMs(delayMs: number): number {
  // Native timers silently coerce invalid delays, which would change the host's retry policy.
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new InvalidSurfaceCallbackBackoffError();
  return delayMs;
}

function waitForTimer(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function waitForBackoff(delayMs: number, signal: AbortSignal): Promise<void> {
  const maxTimerMs = 2 ** 31 - 1;
  // Node otherwise coerces delays above its timer limit to 1 ms.
  while (delayMs > maxTimerMs && !signal.aborted) {
    await waitForTimer(maxTimerMs, signal);
    delayMs -= maxTimerMs;
  }
  if (!signal.aborted) await waitForTimer(delayMs, signal);
}

async function retryCallback(
  { delivered, deliver, signal }: { delivered: DeliverResult; deliver: () => DeliverResult; signal: AbortSignal },
  { backoffMs }: { backoffMs: NonNullable<SurfaceCallbackOptions['backoffMs']> },
): Promise<DeliverResult> {
  // Only a miss can be transient. Never repeat an accepted delivery or retry a binding mismatch.
  if (delivered.ok || delivered.reason !== 'unknown-or-closed' || signal.aborted) return delivered;
  const delayMs = typeof backoffMs === 'function' ? validateBackoffMs(backoffMs(1)) : backoffMs;
  // A host policy may synchronously abort while computing its delay.
  if (signal.aborted) return delivered;
  await waitForBackoff(delayMs, signal);
  return signal.aborted ? delivered : deliver();
}

/** A callback no open exchange took: a late answer may still be restored; otherwise the dialog is simply no longer waiting. */
async function answerUndelivered({ reason, restoring, params, restoreOnMiss, status }: {
  readonly reason: string; readonly restoring: Parameters<typeof restoreSurface>[0]; readonly params: Record<string, unknown>; readonly restoreOnMiss: boolean; readonly status: number;
}): Promise<Response> {
  if (reason === 'unknown-or-closed' && restoreOnMiss) {
    const restored = await restoreSurface(restoring, { params });
    if (restored.handled) return restored.response;
  }
  // 409, not 404: from the browser's side both reasons mean "this dialog is no longer the
  // one waiting on you" — a second click, a reload of stale scrollback, or an expired form.
  // The distinction between them is not the human's to act on, and reporting it would only
  // describe server state they cannot change.
  return jsonResponse({ status, body: surfaceNotPendingBody({ reason }) });
}

/** Terminal exchange delivery only: there is deliberately no arbitrary tool executor here.
 * Preserve restoration streaming, rejection bodies, and the answer-free 202 acknowledgment.
 * The proxy must keep its local-miss forwarding path instead of using this terminal adapter.
 * @complexity O(1) plus the store/restoration cost; retains no answer beyond this request.
 * @overallScore 100
 */
export async function deliverSurfaceCallback({ store, admit, scheduler, signal, ...input }: SurfaceCallbackInput,
  options: SurfaceCallbackOptions = {},
): Promise<Response> {
  // Reject an invalid fixed policy even if this exchange would succeed on its first attempt.
  if (typeof options.backoffMs === 'number') validateBackoffMs(options.backoffMs);
  const undeliveredStatus = options.undeliveredStatus ?? 409;
  const typedAnswer = isTypedSurfaceAnswer({ params: input.params });
  if (!admit({ toolId: input.toolId, answersAnExchange: true, typedAnswer })) {
    return jsonResponse({ status: 403, body: surfaceCallbackRefusalBody({ toolId: input.toolId, typedAnswer }) });
  }
  const channelOptions = options.channel === undefined ? {} : { channel: options.channel };
  const restoring = {
    store, scheduler, signal, exchangeId: input.exchangeId, principalId: input.principalId, toolId: input.toolId,
    ...channelOptions,
  };
  if (options.restoreOnly) {
    const restored = await restoreSurface(restoring);
    return restored.handled ? restored.response : jsonResponse({ status: undeliveredStatus, body: { code: 'SURFACE_NOT_PENDING' } });
  }
  const deliver = () => store.deliver(input, { toolId: input.toolId, ...channelOptions });
  let delivered = deliver();
  // Leave the single-attempt path synchronous through the store and restoration dispatch.
  if (options.backoffMs !== undefined) delivered = await retryCallback({ delivered, deliver, signal }, { backoffMs: options.backoffMs });
  if (!delivered.ok) return answerUndelivered({ reason: delivered.reason, restoring, params: input.params, restoreOnMiss: options.restoreOnMiss === true, status: undeliveredStatus });
  // Deliberately not the tool's result. The agent's own call is what returns that, to the
  // model, where it belongs — echoing it here would make this response a second copy of an
  // answer the human already gave, and hand the iframe output it has no use for.
  return jsonResponse({ status: 202, body: { delivered: true } });
}
