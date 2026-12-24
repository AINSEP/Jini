import { expect, it } from 'vitest';
import { translateAgentRuntimeEvent } from '../event-translation.js';

it('carries cumulative cost and session identity into the durable run wire payload', () => {
  expect(translateAgentRuntimeEvent({ rawEvent: { type: 'usage', costUsd: null,
    cumulativeCostUsd: 2.5, costSessionId: 'claude-session', durationMs: 100 } })).toEqual({
    kind: 'agent', payload: { type: 'usage', cumulativeCostUsd: 2.5,
      costSessionId: 'claude-session', durationMs: 100 },
  });
});

it('ignores malformed metadata and leaves existing per-run cost intact', () => {
  expect(translateAgentRuntimeEvent({ rawEvent: { type: 'usage', costUsd: 0.25,
    cumulativeCostUsd: '2.5', costSessionId: 42 } })).toEqual({
    kind: 'agent', payload: { type: 'usage', costUsd: 0.25 },
  });
});

it('carries the mark that an input count adds up several model calls', () => {
  expect(translateAgentRuntimeEvent({ rawEvent: { type: 'usage', inputSumsModelCalls: true,
    lastCallInputTokens: 40 } })).toEqual({
    kind: 'agent', payload: { type: 'usage', inputSumsModelCalls: true, lastCallInputTokens: 40 },
  });
});

it('forwards reported context occupancy without emitting usage tokens', () => {
  const translate = (used: unknown) => translateAgentRuntimeEvent({ rawEvent: {
    type: 'usage', usage: null, contextWindow: { used, size: 300_000 },
  } });
  expect(translate(230_000)).toEqual({ kind: 'agent', payload: { type: 'usage', contextUsedTokens: 230_000 } });
  expect(translate(0)).toEqual({ kind: 'agent', payload: { type: 'usage', contextUsedTokens: 0 } });
  for (const used of [-1, 1.5, Infinity, '230000']) {
    expect(translate(used)).toEqual({ kind: 'agent', payload: { type: 'usage' } });
  }
});
