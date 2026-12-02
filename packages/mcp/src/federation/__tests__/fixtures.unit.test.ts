import { expect, it, vi } from 'vitest';
import { testPermissionGate } from './fixtures.js';

it.each([undefined, {}, { scope: 'another-workspace' }])(
  'the recording permission gate rejects missing or mismatched scope %j before authorization', async optional => {
    const authorize = vi.fn(async () => ({ allowed: true, reason: 'matched' }));
    const gate = testPermissionGate({ authorize, scope: 'workspace' });
    await expect(gate({
      context: { executionId: 'exec', principal: { id: 'owner' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal },
      permission: 'tools.execute', entityType: 'mcp-server', entityId: 'remote',
    }, optional)).rejects.toThrow(new Error('scope was not forwarded'));
    expect(authorize).not.toHaveBeenCalled();
  },
);
