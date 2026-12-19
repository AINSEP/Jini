import { describe, expect, it } from 'vitest';
import { translatedRunEndReason } from '../child-stream-events.js';
import { childFinishOptions } from '../event-io.js';

describe('childFinishOptions', () => {
  it('omits absent metadata and preserves each supplied value', () => {
    expect(childFinishOptions(undefined, undefined)).toStrictEqual({});
    expect(childFinishOptions('session', undefined)).toStrictEqual({ sessionRef: 'session' });
    expect(childFinishOptions(undefined, 'max_tool_turns')).toStrictEqual({ reason: 'max_tool_turns' });
    expect(childFinishOptions('', '')).toStrictEqual({ sessionRef: '', reason: '' });
  });
});

describe('translatedRunEndReason', () => {
  it('projects only the reason from a run-end frame', () => {
    expect(translatedRunEndReason({ kind: 'run-end', reason: 'max_tool_turns' })).toBe('max_tool_turns');
    expect(translatedRunEndReason({ kind: 'run-end', reason: '' })).toBe('');
    expect(translatedRunEndReason({ kind: 'run-end' })).toBeUndefined();
    expect(translatedRunEndReason({ kind: 'turn-end', stopReason: 'max_tool_turns' })).toBeUndefined();
  });
});
