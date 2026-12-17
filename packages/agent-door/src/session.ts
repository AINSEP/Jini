import type { ChatRunSink, ChatRunUpdate, ObservedChatRun } from '@jini-ai/core/contracts/site/chat-core';
import type { ChatReceipt, Conversation, DoorChat, SendInput } from './contracts.js';
import { createRunObserver, terminal, type RunObserver } from './run-observer.js';

interface Turn extends ChatReceipt {
  observer: RunObserver;
  source: ObservedChatRun;
  current: string;
  stopping?: Promise<void>;
}

function applyUpdate(turn: Turn, update: Extract<ChatRunUpdate, { kind: 'event' | 'state' | 'projection' }>) {
  const { observer } = turn;
  switch (update.kind) {
    case 'event': observer.event(update.event); break;
    case 'projection':
      if (update.content !== undefined && observer.status === 'disconnected') observer.state('running');
      observer.projection(update.events, update.content);
      break;
    case 'state': observer.state(update.status); break;
  }
}

function createRunSinkFactory(runs: Map<string, Turn>, isClosed: () => boolean) {
  return function begin(source: ObservedChatRun, accepted: (receipt: ChatReceipt) => void,
    fallbackId?: () => string | undefined): ChatRunSink {
    let turn: Turn | undefined;
    let conversationId = source.conversationId;
    let duplicate = false;
    const early: ChatRunUpdate[] = [];
    function accept(runId: string) {
      if (turn) {
        if (turn.source === source) turn.current = runId;
        return;
      }
      turn = runs.get(runId) ?? { runId, conversationId: conversationId ?? fallbackId?.() ?? runId,
        current: runId, observer: createRunObserver(), source };
      runs.set(runId, turn);
      turn.source = source;
      if (turn.observer.status === 'disconnected') turn.observer.state('running');
      const attached = turn;
      source.signal.addEventListener('abort', () => {
        if (attached.source === source) attached.observer.state('disconnected');
      }, { once: true });
      for (const item of early.splice(0)) sink(item);
      accepted({ runId, conversationId: turn.conversationId });
    }
    const sink: ChatRunSink = update => {
      if (isClosed() || duplicate || source.signal.aborted) return;
      if (update.kind === 'duplicate') { duplicate = true; early.length = 0; return; }
      if (update.kind === 'conversation') { conversationId = update.conversationId; return; }
      if (update.kind === 'accepted') { accept(update.runId); return; }
      if (!turn) { early.push(update); return; }
      if (source !== turn.source) return;
      applyUpdate(turn, update);
    };
    return sink;
  };
}

/** The receipt identifies the logical turn. A saved checkpoint can replace the attempt
 * that owns status and Stop without invalidating readers of the original receipt. */
export function createSession(
  dispatch: (input: SendInput) => Promise<ChatReceipt>,
  conversations: () => string[] = () => [],
) {
  const runs = new Map<string, Turn>();
  const requests = new Map<string, { input: SendInput; receipt: Promise<ChatReceipt> }>();
  let closed = false;
  function lookup(id: string) {
    const turn = runs.get(id);
    if (!turn) throw new Error('Unknown run');
    return turn;
  }
  async function reconcile(turn: Turn) {
    const { source, current, observer } = turn;
    if (terminal(observer.status) || (observer.status === 'interrupted' && !turn.stopping)) return;
    const status = await Promise.resolve().then(() => source.fetchStatus(current)).catch(() => null);
    if (status && terminal(status) && current === turn.current && source === turn.source &&
        (observer.status === 'disconnected' || turn.stopping)) observer.state(status);
  }
  const chat: DoorChat = {
    async list() {
      const grouped = new Map<string, Conversation['activeRuns'][number][]>();
      for (const id of conversations()) grouped.set(id, []);
      for (const { conversationId, runId, observer, source } of runs.values()) {
        const active = grouped.get(conversationId) ?? [];
        grouped.set(conversationId, active);
        if (!terminal(observer.status)) active.push({ runId, status: observer.status,
          ...(source.attemptId ? { attemptId: source.attemptId } : {}) });
      }
      return Array.from(grouped, ([conversationId, activeRuns]) => ({ conversationId, activeRuns }));
    },
    async send(input) {
      if (closed || !input.text.trim()) throw new Error('Cannot send on a closed session or with blank text');
      const key = input.requestId;
      if (!key) return dispatch(input);
      const previous = requests.get(key);
      if (previous) {
        if (previous.input.text !== input.text || previous.input.conversationId !== input.conversationId)
          throw new Error('Request id already used for a different message');
        return previous.receipt;
      }
      const receipt = dispatch(input);
      requests.set(key, { input: { ...input }, receipt });
      return receipt;
    },
    async read(input) {
      const turn = lookup(input.runId);
      if (turn.observer.status !== 'disconnected' && !turn.stopping) return turn.observer.read(input);
      if (!input.waitMs) {
        await reconcile(turn);
        return turn.observer.read(input);
      }
      // A saved terminal may lag EOF. Poll only while this reader waits, with no
      // overlapping lookups and no dependence on host I/O for the deadline.
      let waiting = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      async function refresh() {
        await reconcile(turn);
        if (waiting && !closed) timer = setTimeout(() => void refresh(), 250);
      }
      void refresh();
      try { return await turn.observer.read(input); }
      finally { waiting = false; clearTimeout(timer); }
    },
    async stop({ runId }) {
      const turn = lookup(runId);
      if (!terminal(turn.observer.status)) {
        turn.stopping ??= turn.source.stop().catch(error => { delete turn.stopping; throw error; });
        await turn.stopping;
        await reconcile(turn);
      }
      return { status: turn.observer.status };
    },
    close() {
      closed = true;
      for (const turn of runs.values()) turn.observer.close();
      runs.clear();
      requests.clear();
    },
  };
  return { chat, begin: createRunSinkFactory(runs, () => closed) };
}
