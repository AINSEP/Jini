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

});
