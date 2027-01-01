import { expect, it } from 'vitest';
import { translateAgentRuntimeEvent } from '../event-translation.js';

it.each(['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'])('ignores inherited daemon event type %s', type => {
  expect(translateAgentRuntimeEvent({ rawEvent: { type } })).toEqual({ kind: 'ignored' });
  expect(translateAgentRuntimeEvent({ rawEvent: { type: 'text_delta', delta: 'kept' } })).toEqual({
    kind: 'agent', payload: { type: 'text_delta', delta: 'kept' },
  });
});

it('carries a typed no-reply reason to the run error without copying wire details', () => {
  const message = 'The agent returned no reply after denying a tool action.';
  const event = { type: 'error', code: 'NO_REPLY', message, details: { token: 'private-wire-token' } };
  expect(translateAgentRuntimeEvent({ rawEvent: { ...event, reason: 'permission_denied' } })).toEqual({
    kind: 'error', payload: { message, error: { code: 'NO_REPLY', message, details: { reason: 'permission_denied' } } },
  });
  expect(translateAgentRuntimeEvent({ rawEvent: { ...event, reason: 'private-wire-reason' } })).toEqual({
    kind: 'error', payload: { message, error: { code: 'NO_REPLY', message } },
  });
});

it('only forwards the image receipt fields to the run', () => {
  const payload = { type: 'generated_image', id: 'item-1', status: 'completed', origin: 'codex', contentId: 'file:file-1' };
  expect(translateAgentRuntimeEvent({ rawEvent: { ...payload, result: 'private', url: 'https://example.invalid' } }))
    .toEqual({ kind: 'agent', payload });
  expect(translateAgentRuntimeEvent({ rawEvent: { ...payload, contentId: 'https://example.invalid' } }))
    .toEqual({ kind: 'ignored' });
});
