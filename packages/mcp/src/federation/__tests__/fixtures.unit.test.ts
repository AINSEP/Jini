import { expect, it, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import { testPermissionGate, TestPermissionDeniedError } from './fixtures.js';

const context: ToolExecutionContext = {
  executionId: 'exec', principal: { id: 'owner' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal,
};

it.each([undefined, { scope: 'foreign' }])('a missing or foreign scope never reaches the permission evaluator (%j)', async optional => {
  const authorize = vi.fn(async () => ({ allowed: true, reason: 'allowed' }));
  const gate = testPermissionGate({ authorize, scope: 'workspace' });
  await expect(gate({ context, permission: 'read', entityType: 'connection', entityId: 'server' }, optional))
    .rejects.toThrow('scope was not forwarded');
  expect(authorize.mock.calls).toEqual([]);
});

it('the gate forwards the full permission request and preserves the evaluator denial', async () => {
  const authorize = vi.fn(async () => ({ allowed: false, reason: 'connection is not granted' }));
  const gate = testPermissionGate({ authorize, scope: 'workspace' });
  const input = { context, permission: 'read', entityType: 'connection', entityId: 'server' };
  const denied = gate(input, { scope: 'workspace' });
  await expect(denied).rejects.toBeInstanceOf(TestPermissionDeniedError);
  await expect(denied).rejects.toThrow('connection is not granted');
  expect(authorize.mock.calls).toEqual([[{ principalId: 'owner', permission: 'read', scope: 'workspace', entityType: 'connection', entityId: 'server' }]]);
  authorize.mockResolvedValueOnce({ allowed: true, reason: 'granted' });
  await expect(gate(input, { scope: 'workspace' })).resolves.toBeUndefined();
});
