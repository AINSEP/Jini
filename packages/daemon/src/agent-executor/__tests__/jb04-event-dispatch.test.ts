import { expect, it } from 'vitest';
import { translateAgentRuntimeEvent } from '../event-translation.js';

it.each(['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'])('ignores inherited daemon event type %s', type => {
  expect(translateAgentRuntimeEvent({ rawEvent: { type } })).toEqual({ kind: 'ignored' });
  expect(translateAgentRuntimeEvent({ rawEvent: { type: 'text_delta', delta: 'kept' } })).toEqual({
    kind: 'agent', payload: { type: 'text_delta', delta: 'kept' },
  });
});
