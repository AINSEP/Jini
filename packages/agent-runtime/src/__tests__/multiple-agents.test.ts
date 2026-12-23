import { describe, expect, it } from 'vitest';
import { MULTIPLE_AGENTS_GUIDANCE, resolveMultipleAgents } from '../multiple-agents.js';

describe('resolveMultipleAgents', () => {
  it('allows subagents and asks for them when on', () => {
    expect(resolveMultipleAgents({ on: true, supportsSubagents: true })).toEqual({ subagents: true, guidance: MULTIPLE_AGENTS_GUIDANCE });
  });
  it('gives no instruction to a runtime without a subagent tool', () => {
    expect(resolveMultipleAgents({ on: true, supportsSubagents: false })).toEqual({ subagents: true, guidance: '' });
  });
  it.each([true, false])('denies subagents when off (runtime support: %s)', supportsSubagents => {
    expect(resolveMultipleAgents({ on: false, supportsSubagents })).toEqual({ subagents: false, guidance: '' });
  });
});
