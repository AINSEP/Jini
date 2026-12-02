import { describe, expect, it } from 'vitest';
import * as agentProtocolBarrel from '../index.js';

describe('agent-protocol/index root barrel', () => {
  it('re-exports the live session entry points', () => {
    expect(typeof agentProtocolBarrel.attachAcpSession).toBe('function');
    expect(typeof agentProtocolBarrel.attachPiRpcSession).toBe('function');
  });
});
