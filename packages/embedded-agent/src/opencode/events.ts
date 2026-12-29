import type { Event, Part } from '@opencode-ai/sdk/v2';
import type { EmbeddedAgentEvent, EmbeddedTurn } from '../contracts.js';
import { scrubValue } from '../stream-redaction.js';

export function openCodeEvents(turn: EmbeddedTurn, key: string) {
  const partTypes = new Map<string, Part['type']>();
  const calls = new Set<string>();
  const results = new Set<string>();
  const completedSteps = new Set<string>();
  let failed = false;
  let streamed = false;
  const startedAt = Date.now();
  function send(payload: EmbeddedAgentEvent['payload']) {
    turn.onEvent?.({ event: 'agent', payload: scrubValue(payload, key) });
  }
  function partUpdate(part: Part) {
    partTypes.set(part.id, part.type);
    if (part.type === 'tool' && part.state.status !== 'pending') {
      if (!calls.has(part.callID)) {
        calls.add(part.callID);
        send({ type: 'tool_use', id: part.callID, name: part.tool, input: part.state.input });
      }
      if ((part.state.status === 'completed' || part.state.status === 'error') && !results.has(part.callID)) {
        results.add(part.callID);
        send({ type: 'tool_result', toolUseId: part.callID, isError: part.state.status === 'error',
          content: part.state.status === 'error' ? part.state.error : part.state.output });
      }
    }
    if (part.type === 'step-finish' && !completedSteps.has(part.id)) {
      completedSteps.add(part.id);
      const { input, output, total, cache } = part.tokens;
      send({ type: 'usage', usage: { input_tokens: input, output_tokens: output, total_tokens: total,
        cached_read_tokens: cache.read, cached_write_tokens: cache.write }, costUsd: part.cost, durationMs: Date.now() - startedAt });
    }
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
          if (event.properties.part.sessionID === sessionID || event.properties.part.type === 'tool' ||
              event.properties.part.type === 'step-finish') partUpdate(event.properties.part);
          break;
        case 'message.part.delta':
          if (event.properties.sessionID === sessionID && event.properties.field === 'text') {
            delta(event.properties.partID, event.properties.delta);
          }
          break;
        case 'session.error':
          if (!event.properties.sessionID || event.properties.sessionID === sessionID) {
            failed = true;
            const error = event.properties.error;
            const details = error?.data;
            send({ type: 'error', message: details && 'message' in details ? details.message : 'OpenCode session failed.' });
          }
          break;
      }
    },
  };
}
