import { expect, expectTypeOf, it } from 'vitest';
import * as errors from '@jini-ai/core/contracts/api-errors';
import * as events from '@jini-ai/core/contracts/run-events';
import * as run from '@jini-ai/core/contracts/run';
import * as protocol from '../index.js';
import type * as legacyErrors from '../errors.js';
import type * as legacyEvents from '../events.js';
import type * as legacyRun from '../run.js';

it('keeps every existing protocol run and error value as the same core export', () => {
  expectTypeOf<typeof errors>().toEqualTypeOf<typeof legacyErrors>();
  expectTypeOf<typeof events>().toEqualTypeOf<typeof legacyEvents>();
  expectTypeOf<typeof run>().toEqualTypeOf<typeof legacyRun>();
  expect(Object.keys(errors).sort()).toEqual(['GENERIC_ERROR_CODES', 'createApiError', 'createApiErrorResponse', 'decodeApiError']);
  expect(Object.keys(events)).toEqual(['RUN_PROTOCOL_VERSION']);
  expect(Object.keys(run).sort()).toEqual(['RUN_STATES', 'TERMINAL_RUN_STATES', 'isTerminalRunState']);
  for (const contracts of [errors, events, run]) {
    for (const [name, value] of Object.entries(contracts)) {
      expect(Reflect.get(protocol, name), name).toBe(value);
    }
  }
});

it('preserves discriminated event payloads and relay receipts through the protocol root', () => {
  expectTypeOf<events.RunProtocolEvent>().toEqualTypeOf<protocol.RunProtocolEvent>();
  expectTypeOf<events.RunAgentPayload>().toEqualTypeOf<protocol.RunAgentPayload>();
  expectTypeOf<events.RelayedUserMessage>().toEqualTypeOf<protocol.RelayedUserMessage>();
  expectTypeOf<events.MessageRelayVia>().toEqualTypeOf<protocol.MessageRelayVia>();
  expectTypeOf<errors.RunErrorPayload>().toEqualTypeOf<protocol.RunErrorPayload>();
  expectTypeOf<run.RunStatus>().toEqualTypeOf<protocol.RunStatus>();
  expectTypeOf<run.RunCancelRequest>().toEqualTypeOf<protocol.RunCancelRequest>();
  const payload: events.RunAgentPayload = {
    type: 'user_message', id: 'message-1', text: 'continue', deliveryState: 'consumed', via: 'check_messages',
  };
  const compatible: protocol.RunAgentPayload = payload;
  expect(compatible).toEqual({
    type: 'user_message', id: 'message-1', text: 'continue', deliveryState: 'consumed', via: 'check_messages',
  });
});
