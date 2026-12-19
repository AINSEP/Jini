import type { AssistantHost, TurnOptions } from '@jini-ai/daemon/host';
import type { RunState } from '@jini-ai/protocol';
import type { DoorChat } from './contracts.js';
import { terminal } from './run-observer.js';
import { createSession } from './session.js';

export type TurnInputDefaults<S> = TurnOptions<S> & { agentId: string };

function status(state: RunState) {
  if (state === 'cancelled') return 'canceled';
  return terminal(state) ? state : 'running';
}

export function fromAssistantHost<S>(
  host: Pick<AssistantHost<S>, 'startTurn' | 'lifecycle'>, defaults: () => TurnInputDefaults<S>,
): DoorChat {
  const { lifecycle } = host;
  const lifetime = new AbortController();

  const session = createSession(async input => {
    const { agentId, ...options } = defaults();
    const conversationId = input.conversationId ?? options.conversationId ?? crypto.randomUUID();
    const { runId } = await host.startTurn({ prompt: input.text, agentId }, { ...options, conversationId });
    const signal = AbortSignal.any([lifetime.signal]);
    signal.throwIfAborted();
    const sink = session.begin({ conversationId, signal,
      fetchStatus: async () => {
        const run = await lifecycle.get({ runId });
        return run ? status(run.state) : null;
      },
      stop: async () => {
        const result = await lifecycle.cancel({ runId });
        sink({ kind: 'state', status: status(result.state) });
      },
    }, () => {});
    sink({ kind: 'accepted', runId });
    const disconnected = () => sink({ kind: 'state', status: 'disconnected' });
    // Subscribe (including replay) before reading terminal state: a fast CLI can
    // finish before startTurn returns. Its transcript must precede settlement.
    const seen = new Set<string>();
    const subscription = await lifecycle.stream({ runId, onEvent(frame) {
      if (frame.runId !== runId || frame.durability !== 'durable' || seen.has(frame.eventId)) return;
      seen.add(frame.eventId);
      if (frame.kind === 'agent') {
        const item = frame.payload;
        if (item.type === 'text_delta') sink({ kind: 'event', event: { kind: 'text', text: item.delta } });
        else sink({ kind: 'event', event: { kind: 'ext', name: item.type, data: null } });
      }
      if (frame.kind === 'end' && frame.payload.status) sink({ kind: 'state', status: frame.payload.status });
    } }).catch(() => null);
    const detach = subscription?.kind === 'ok' ? subscription.unsubscribe : undefined;
    if (!detach) disconnected();
    if (signal.aborted) { detach?.(); signal.throwIfAborted(); }
    if (detach) signal.addEventListener('abort', detach, { once: true });
    void lifecycle.waitForTerminal({ runId }, { signal }).then(run => {
      sink({ kind: 'state', status: status(run.state) });
    }, disconnected).finally(() => {
      if (!detach || signal.aborted) return;
      signal.removeEventListener('abort', detach);
      detach();
    });
    return { runId, conversationId };
  });
  return { ...session.chat, close() { session.chat.close(); lifetime.abort(); } };
}
