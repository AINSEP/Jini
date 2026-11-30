import { expect, it } from 'vitest';
import { createApiError } from '@jini-ai/core/contracts/api-errors';
import { RUN_PROTOCOL_VERSION, type RunAgentPayload, type RunProtocolEvent } from '@jini-ai/core/contracts/run-events';
import { isTerminalRunState } from '@jini-ai/core/contracts/run';
import { createInMemoryEventLog } from '../event-log.js';
import { createRunLifecycle } from '../run-lifecycle.js';

it('replays core-typed payloads and structured errors through the real daemon event log', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'opaque-context' }, { runId: 'core-contract-run' });
  const payload: RunAgentPayload = {
    type: 'user_message', id: 'message-1', text: 'continue', deliveryState: 'consumed', via: 'tool-result',
  };
  const error = createApiError({ code: 'LEASE_EXPIRED', message: 'The lease expired. Retry the request.' }, { retryable: true });
  await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: payload } });
  await lifecycle.emit({ runId: run.id, input: { event: 'error', data: { message: error.message, error } } });
  await lifecycle.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: true });
  const events: RunProtocolEvent[] = [];
  expect(await lifecycle.stream({ runId: run.id, onEvent: event => events.push(event) })).toMatchObject({ kind: 'ok' });
  expect(events.map(event => ({ kind: event.kind, payload: event.payload }))).toEqual([
    { kind: 'start', payload: { runId: run.id, contextRef: 'opaque-context' } },
    { kind: 'agent', payload },
    { kind: 'error', payload: { message: error.message, error } },
    { kind: 'end', payload: { code: 1, signal: null, status: 'failed', resumable: true } },
  ]);
  expect(events.map(event => event.protocolVersion)).toEqual([RUN_PROTOCOL_VERSION, RUN_PROTOCOL_VERSION, RUN_PROTOCOL_VERSION, RUN_PROTOCOL_VERSION]);
  expect(events.map(event => event.eventId)).toEqual(events.map(event => `${run.id}:${event.opaqueCursor}`));
  const finished = await lifecycle.get({ runId: run.id });
  expect(finished?.state).toBe('failed');
  expect(isTerminalRunState({ state: finished!.state })).toBe(true);
});
