import type { SurfaceExchangeBinding, SurfaceExchangeStore, SurfaceMessage } from '@jini-ai/core';

export interface SurfaceWindowDecisionInput<Answer> {
  binding: SurfaceExchangeBinding;
  signal: AbortSignal;
  validate(answer: Answer): void;
}

export interface SurfaceWindowDecision<Answer> {
  id: string;
  signal: AbortSignal;
  result: Promise<SurfaceMessage>;
  answer(input: { exchangeId: string; ownerId: string; answer: Answer }): void;
}

/** Open one decision using the store's strict timed exchange and the initiating operation's signal.
 * Give the returned signal to window delivery so every addressed card follows this decision.
 */
export function bindSurfaceWindowDecision<Answer>(
  store: Pick<SurfaceExchangeStore, 'open' | 'deliver'>,
  { binding, signal, validate }: SurfaceWindowDecisionInput<Answer>,
): SurfaceWindowDecision<Answer> {
  signal.throwIfAborted();
  const target = { ...binding };
  const exchange = store.open({ binding: target, emit: async () => {} });
  // The authenticated decision route is the only caller of this specialized delivery port.
  const terminal = new AbortController();
  const close = () => {
    exchange.close({});
    terminal.abort();
  };
  signal.addEventListener('abort', close, { once: true });
  const result = exchange.receive({}).finally(() => {
    signal.removeEventListener('abort', close);
    close();
  });
  return {
    id: exchange.id,
    signal: terminal.signal,
    result,
    answer({ exchangeId, ownerId, answer }) {
      // Validation precedes consumption. The canonical exchange and authenticated owner must match.
      if (terminal.signal.aborted || exchangeId !== exchange.id || ownerId !== target.principalId) {
        throw new Error('Window decision unavailable');
      }
      validate(answer);
      const accepted = store.deliver({ exchangeId, principalId: ownerId, params: { answer } }, target);
      if (!accepted.ok) throw new Error('Window decision unavailable');
      // Close synchronously after delivery so another route cannot enqueue a second decision.
      close();
    },
  };
}
