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

export function openCodeEvents(turn: AgentHarnessTurn, key: string) {
  const partTypes = new Map<string, Part['type']>();
  const calls = new Map<string, string>();
  const emittedIds = new Set<string>();
  const suffix = { next: 1 };
  const results = new Set<string>();
  const completedSteps = new Set<string>();
  let failed = false;
  let streamed = false;
  const startedAt = Date.now();
  function send(payload: AgentHarnessEvent['payload']) {
    turn.onEvent?.({ event: 'agent', payload: scrubValue(payload, key) });
  }
  function toolUpdate(part: Extract<Part, { type: 'tool' }>) {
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
  }
  function partUpdate(part: Part, sessionID: string) {
    if (part.sessionID !== sessionID && part.type !== 'tool' && part.type !== 'step-finish') return;
    partTypes.set(part.id, part.type);
    if (part.type === 'tool') toolUpdate(part);
    if (part.type === 'step-finish' && !completedSteps.has(part.id)) {
      completedSteps.add(part.id);
      const { input, output, total, cache } = part.tokens;
      send({ type: 'usage', usage: { input_tokens: input, output_tokens: output, total_tokens: total,
        cached_read_tokens: cache.read, cached_write_tokens: cache.write }, costUsd: part.cost, durationMs: Date.now() - startedAt });
    }
  }
  function sessionError({ sessionID, error }: Extract<Event, { type: 'session.error' }>['properties'], activeSession: string) {
    if (sessionID && sessionID !== activeSession) return;
    failed = true;
    const details = error?.data;
    send({ type: 'error', message: details && 'message' in details ? details.message : 'OpenCode session failed.' });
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
        case 'session.error':
          sessionError(event.properties, sessionID);
          break;
      }
    },
  };
}
