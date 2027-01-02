import type { Event, Part } from '@opencode-ai/sdk/v2';
import type { AgentHarnessEvent, AgentHarnessTurn } from '../../contracts.js';
import { scrubValue } from '../../stream-redaction.js';

/** `id` if unused, else `id` with a suffix; `suffix` keeps counting across the turn's messages. */
function unusedCallID(id: string, used: ReadonlySet<string>, suffix: { next: number }) {
  let callID = id;
  while (used.has(callID)) {
    callID = id + ':' + suffix.next;
    suffix.next += 1;
  }
  return callID;
}

function createToolUpdate(send: (payload: AgentHarnessEvent['payload']) => void) {
  const calls = new Map<string, string>();
  const emittedIds = new Set<string>();
  const suffix = { next: 1 };
  const results = new Set<string>();
  return function toolUpdate(part: Extract<Part, { type: 'tool' }>) {
    const { state } = part;
    if (state.status === 'pending') return;
    // A provider can restart its call numbering on each message. The part ID
    // stays stable through updates, including repeated completion events.
    let callID = calls.get(part.id);
    if (callID === undefined) {
      callID = unusedCallID(part.callID, emittedIds, suffix);
      calls.set(part.id, callID);
      emittedIds.add(callID);
      send({ type: 'tool_use', id: callID, name: part.tool, input: state.input });
    }
    if (state.status !== 'completed' && state.status !== 'error') return;
    if (results.has(callID)) return;
    results.add(callID);
    send({ type: 'tool_result', toolUseId: callID, isError: state.status === 'error',
      content: state.status === 'error' ? state.error : state.output });
  };
}

export function openCodeEvents(turn: AgentHarnessTurn, key: string) {
  const partTypes = new Map<string, Part['type']>();
  const completedSteps = new Set<string>();
  let failed = false;
  let outputLimited = false;
  let providerError: string | undefined;
  let streamed = false;
  const startedAt = Date.now();
  function send(payload: AgentHarnessEvent['payload']) {
    turn.onEvent?.({ event: 'agent', payload: scrubValue(payload, key) });
  }
  const toolUpdate = createToolUpdate(send);
  function partUpdate(part: Part, sessionID: string) {
    if (part.sessionID !== sessionID && part.type !== 'tool' && part.type !== 'step-finish') return;
    partTypes.set(part.id, part.type);
    if (part.type === 'tool') toolUpdate(part);
    if (part.type === 'step-finish' && !completedSteps.has(part.id)) {
      completedSteps.add(part.id);
      if (part.sessionID === sessionID) outputLimited = part.reason === 'length';
      const { input, output, total, cache } = part.tokens;
      send({ type: 'usage', usage: { input_tokens: input, output_tokens: output, total_tokens: total,
        cached_read_tokens: cache.read, cached_write_tokens: cache.write }, costUsd: part.cost, durationMs: Date.now() - startedAt });
    }
  }
  function retry({ sessionID, status }: Extract<Event, { type: 'session.status' }>['properties'], active: string) {
    if (sessionID !== active || status.type !== 'retry') return;
    providerError = scrubValue(status.message, key) || providerError;
    send({ type: 'status', label: 'Retrying', sessionId: active, attempt: status.attempt, detail: providerError });
  }
  function sessionError({ sessionID, error }: Extract<Event, { type: 'session.error' }>['properties'], activeSession: string) {
    if (sessionID && sessionID !== activeSession) return;
    failed = true;
    const details = error?.data;
    const reason = details && 'message' in details ? details.message : undefined;
    send({ type: 'error', sessionId: activeSession, message: reason || providerError || 'OpenCode session failed.' });
  }
  function delta(partId: string, text: string) {
    if (partTypes.get(partId) === 'reasoning') {
      send({ type: 'thinking_delta', delta: text });
      return;
    }
    if (!streamed) {
      streamed = true;
      send({ type: 'status', label: 'streaming', ttftMs: Date.now() - startedAt });
    }
    send({ type: 'text_delta', delta: text });
  }
  return {
    send,
    failed: () => failed,
    /** Whether the turn's last reply was cut off by the model's output limit. */
    outputLimited: () => outputLimited,
    disconnected(sessionId: string, failure: unknown) {
      if (failed) return;
      failed = true;
      const detail = providerError || (failure instanceof Error ? failure.message : undefined);
      const message = detail ? `OpenCode closed the event stream. ${detail}` : 'OpenCode closed the event stream.';
      send({ type: 'error', sessionId, code: 'STREAM_DISCONNECTED', message });
    },
    map(event: Event, sessionID: string) {
      switch (event.type) {
        case 'message.part.updated':
          partUpdate(event.properties.part, sessionID);
          break;
        case 'message.part.delta':
          if (event.properties.sessionID === sessionID && event.properties.field === 'text') {
            delta(event.properties.partID, event.properties.delta);
          }
          break;
        case 'session.status':
          retry(event.properties, sessionID);
          break;
        case 'session.error':
          sessionError(event.properties, sessionID);
          break;
      }
    },
  };
}
