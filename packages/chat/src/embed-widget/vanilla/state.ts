
import type { ChatMessage } from '../../core/messages.js';
import { assistantContentFromEvents } from '../../core/assistant-content.js';
import type { ChatTransport, TurnTerminalEvent } from '../../core/transport.js';
import type { BrowserSessionStore } from '../browser/session-store.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

export interface VanillaChatState {
  readonly open: boolean;
  readonly messages: ChatMessage[];
  readonly busy: boolean;
  readonly error: string | null;
}
export interface VanillaChatControllerArgs {
  readonly transport: ChatTransport;
  readonly session: BrowserSessionStore;
  readonly agentId: string;
  readonly ids: (args: Record<string, never>) => string;
  readonly createAbortController: (args: Record<string, never>) => AbortController;
  readonly onChange: (args: { state: VanillaChatState }) => void;
}

function createReplyHandlers({ reply, abort, isCurrent, clearActive, getState, setState, publish }: {
  reply: ChatMessage; abort: AbortController; isCurrent: () => boolean; clearActive: () => void;
  getState: () => VanillaChatState; setState: (input: { state: VanillaChatState }) => void;
  publish: (options: { persist?: boolean }) => void;
}) {
  let events: AgentEvent[] = [];
  let failed = false;
  let settled = false;
  const current = () => isCurrent() && !settled;
  const updateReply = (next: ChatMessage, { persist = false }: { persist?: boolean } = {}) => {
    const state = getState();
    setState({ state: { ...state, messages: state.messages.map(message => message.id === reply.id ? next : message) } });
    publish({ persist });
  };
  const fail = (_error: Error) => {
    if (!current()) return;
    failed = true;
    const state = { ...getState(), error: 'The message could not be sent to the agent; send it again.' };
    setState({ state });
    updateReply({ ...reply, content: assistantContentFromEvents({ events }), events: [...events], runStatus: 'failed' });
  };
  const done = (final: AgentEvent[], { terminal }: { terminal?: TurnTerminalEvent } = {}) => {
    if (!current()) return;
    settled = true;
    clearActive();
    events = final;
    setState({ state: { ...getState(), busy: false,
      ...(terminal && terminal.status !== 'failed' ? { error: null } : {}) } });
    const completedStatus = terminal?.status ?? (abort.signal.aborted ? 'canceled' : 'succeeded');
    updateReply({ ...reply, content: assistantContentFromEvents({ events }), events: [...events],
      runStatus: terminal?.status ?? (failed ? 'failed' : completedStatus) }, { persist: true });
  };
  const onEvent = (event: AgentEvent) => {
    if (!current()) return;
    events = [...events, event];
    updateReply({ ...reply, content: assistantContentFromEvents({ events }), events: [...events], runStatus: failed ? 'failed' : 'running' });
  };
  const handlers = terminalReplyHandlers({ current, onEvent, fail, done });
  return {
    handlers,
    transportFailed(error: unknown) {
      fail(error instanceof Error ? error : new Error(String(error)));
      done(events);
    },
  };
}

function terminalReplyHandlers({ current, onEvent, fail, done }: {
  current: () => boolean; onEvent: (event: AgentEvent) => void; fail: (error: Error) => void;
  done: (events: AgentEvent[], options?: { terminal?: TurnTerminalEvent }) => void;
}, _options = {}): Parameters<ChatTransport['startRun']>[1] {
  return {
    onEvent, onError: fail, onDone: events => done(events),
    onTerminal: event => {
      if (!current()) return;
      if (event.status === 'failed') fail(event.error ?? new Error('Turn failed'));
      done(event.events, { terminal: event });
    },
  };
}

/**
 * Framework-free visitor state over the existing transport/session owners.
 * Restored messages never replay effects; page control belongs to the shared frontend bridge.
 * Terminal navigation flushes the transport snapshot before the host tears down the page.
 * Reset invalidates callbacks before aborting, preventing late chunks from reviving a thread.
 * @complexity O(retained transcript + reply events + reply characters) per update; storage writes
 * occur only on settle/open/reset/navigation, never per streamed chunk. Session bounds persisted bytes.
 */
export function createVanillaChatController(args: VanillaChatControllerArgs, _options = {}) {
  const initial = args.session.load({});
  let state: VanillaChatState = { ...initial, busy: false, error: null };
  let generation = 0;
  let active: AbortController | null = null;
  const publish = ({ persist = true }: { persist?: boolean } = {}) => {
    if (persist) args.session.save({ state: { open: state.open, messages: state.messages } });
    args.onChange({ state });
  };
  return {
    getState(_input: Record<string, never> = {}, _opts = {}) { return state; },
    setOpen({ open }: { open: boolean }, _opts = {}) { state = { ...state, open }; publish(); },
    async send({ text }: { text: string }, _opts = {}) {
      const content = text.trim();
      if (!content || state.busy) return false;
      generation += 1;
      const token = generation;
      const abort = args.createAbortController({});
      active = abort;
      const history = [...state.messages, { id: args.ids({}), role: 'user' as const, content }];
      const reply: ChatMessage = { id: args.ids({}), role: 'assistant', content: '', events: [], runStatus: 'running' };
      state = { ...state, messages: [...history, reply], busy: true, error: null };
      publish({ persist: false });
      const { handlers, transportFailed } = createReplyHandlers({
        reply, abort, isCurrent: () => token === generation, clearActive: () => { active = null; },
        getState: () => state, setState: ({ state: next }) => { state = next; }, publish,
      });
      try {
        await args.transport.startRun({ history, agentId: args.agentId, assistantMessageId: reply.id, signal: abort.signal }, handlers);
      } catch (error) { transportFailed(error); }
      return true;
    },
    cancel(_input: Record<string, never> = {}, _opts = {}) { active?.abort(); },
    reset(_input: Record<string, never> = {}, _opts = {}) {
      generation += 1;
      active?.abort();
      active = null;
      args.session.clear({});
      state = { open: state.open, messages: [], busy: false, error: null };
      publish();
    },
    dispose(_input: Record<string, never> = {}, _opts = {}) { generation += 1; active?.abort(); active = null; },
  };
}
