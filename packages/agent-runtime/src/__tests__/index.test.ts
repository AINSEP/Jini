import { describe, expect, it } from 'vitest';
import * as pkgBarrel from '../index.js';

describe('@jini-ai/agent-runtime root barrel', () => {
  it('re-exports the agent-protocol public surface', () => {
    expect(typeof pkgBarrel.attachAcpSession).toBe('function');
    expect(typeof pkgBarrel.attachPiRpcSession).toBe('function');
  });

  it('re-exports the runtimes/ registry + defs + stream-parser surface', () => {
    expect(Array.isArray(pkgBarrel.AGENT_DEFS)).toBe(true);
    expect(pkgBarrel.AGENT_DEFS.length).toBeGreaterThan(0);
    expect(typeof pkgBarrel.getAgentDef).toBe('function');
    expect(typeof pkgBarrel.detectAgents).toBe('function');
    expect(typeof pkgBarrel.createClaudeStreamHandler).toBe('function');
    expect(typeof pkgBarrel.createJsonEventStreamHandler).toBe('function');
    expect(typeof pkgBarrel.createQoderStreamHandler).toBe('function');
  });

  it('exports the canonical Pi parser and parses model rows', () => {
    expect(typeof pkgBarrel.parsePiModels).toBe('function');
    const stdout = 'provider model\nopenai gpt-5\nanthropic claude\n';
    expect(pkgBarrel.parsePiModels({ stdout })).toEqual([
      { id: 'default', label: 'Default (CLI config)' },
      { id: 'openai/gpt-5', label: 'openai/gpt-5' },
      { id: 'anthropic/claude', label: 'anthropic/claude' },
    ]);
  });
});
