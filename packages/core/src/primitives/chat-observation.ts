import type { AgentEvent, ChatRunSink, ChatTurnStatus } from '../contracts/site/chat-core.js';

interface Projection {
  content: string;
  events?: AgentEvent[];
  runId?: string;
  runStatus?: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';
}

interface Delivery<Message> {
  onEvent(event: AgentEvent): void;
  onDone(events: AgentEvent[]): void;
  onError(error: Error): void;
  onCheckpoint?(message: Message): void;
  onTerminal?(event: { status: 'succeeded' | 'failed' | 'canceled'; events: AgentEvent[]; runId?: string }): void;
  onDuplicate?(settlement: { outcome: 'duplicate'; attemptId?: string }): void;
  onTurnState?(status: ChatTurnStatus): void;
  onConversation?(conversationId: string): void;
}

/** Tap delivery before the UI reduces it. A late saved receipt after onDone remains visible
 * even when the UI already closed the stream. Only a checkpoint can move to a new attempt. */
export function observedRunHandlers<Message extends Projection = Projection>(
  { sink, runId }: { sink: ChatRunSink; runId: () => string | null | undefined },
  { target }: { target?: Delivery<Message> } = {},
): Delivery<Message> {
  let current: string | undefined;
  const accept = (runId: string) => {
    current = runId;
    sink({ kind: 'accepted', runId });
  };
  const disconnected = () => sink({ kind: 'state', status: 'disconnected' });
  return {
    ...target,
    onTurnState: status => sink({ kind: 'state', status }),
    onConversation: conversationId => sink({ kind: 'conversation', conversationId }),
    onEvent(event) {
      sink({ kind: 'event', event });
      target?.onEvent(event);
    },
    onCheckpoint(message) {
      if (message.runId) accept(message.runId);
      sink({ kind: 'projection', events: message.events ?? [], content: message.content });
      const status = message.runStatus;
      if (status && status !== 'queued' && status !== 'running') sink({ kind: 'state', status });
      target?.onCheckpoint?.(message);
    },
    onTerminal(event) {
      const expected = current ?? runId();
      if (!expected || !event.runId || expected === event.runId) {
        if (event.runId) accept(event.runId);
        sink({ kind: 'projection', events: event.events });
        sink({ kind: 'state', status: event.status });
      }
      target?.onTerminal?.(event);
    },
    onDuplicate(settlement) {
      sink({ kind: 'duplicate' });
      target?.onDuplicate?.(settlement);
    },
    onDone(events) {
      sink({ kind: 'projection', events });
      disconnected();
      target?.onDone(events);
    },
    onError(error) {
      disconnected();
      target?.onError(error);
    },
  };
}
