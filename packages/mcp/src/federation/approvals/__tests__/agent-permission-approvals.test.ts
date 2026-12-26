import { expect, it, vi } from 'vitest';
import { createAgentPermissionApprovals } from '../agent-permission-approvals.js';

const context = { principal: { id: 'owner' }, run: { id: 'run-1' } };
const signal = new AbortController().signal;
const personal = { conversationId: 'chat-1', principalId: 'owner', turnId: 'run-1', signal };

function setup(confirmed: boolean) {
  const ask = vi.fn(async () => confirmed
    ? { confirmed: true as const }
    : { confirmed: false as const, result: { message: 'The owner said no.' } });
  const contextFor = vi.fn(() => context);
  return { ask, contextFor, ...createAgentPermissionApprovals({ humanConfirm: { ask }, surfaceExchanges: undefined, contextFor }) };
}

it('puts a card before a personal send and none before a read', async () => {
  const { ask, contextFor, personalToolApproval } = setup(false);
  await expect(personalToolApproval.approve({ callId: '1', serverName: 'mail', toolName: 'list_messages', input: {},
    annotations: { readOnlyHint: true } }, personal)).resolves.toEqual({ approved: true });
  expect(ask).not.toHaveBeenCalled();
  await expect(personalToolApproval.approve({ callId: '2', serverName: 'mail', toolName: 'send_email',
    input: { to: 'a@example.com' } }, personal)).resolves.toMatchObject({ approved: false });
  expect(contextFor).toHaveBeenCalledWith({ runId: 'run-1', signal });
});

it('shows each path on the delete card and keeps the refusal text', async () => {
  const { ask, nativeDeleteApproval } = setup(false);
  const decision = await nativeDeleteApproval.requestApproval({ mode: 'targets', targets: [{
    requestedPath: 'notes.txt', realPath: '/work/notes.txt', exists: true, kind: 'file',
    source: { kind: 'native', tool: 'Delete' },
  }] }, { turnId: 'run-1', workspaceRoot: '/work', signal });
  expect(decision).toEqual({ approved: false, reason: 'The owner said no.' });
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ context, spec: expect.objectContaining({
    danger: true, details: [{ label: 'File', value: '/work/notes.txt', format: 'code' }],
  }) }));
});
