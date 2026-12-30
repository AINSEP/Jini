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

it('allows ordinary unattended calls and refuses actions that would need a card', async () => {
  const { ask, contextFor, personalToolApproval } = setup(true);
  const call = { callId: '1', serverName: 'tools', input: {} };
  const check = personalToolApproval.approveUnattended!;
  await expect(check({ ...call, toolName: 'list_items' })).resolves.toEqual({ approved: true });
  await expect(check({ ...call, toolName: 'update_title' })).resolves.toEqual({ approved: true });
  for (const toolName of ['delete_item', 'publish_item', 'transfer_money']) {
    await expect(check({ ...call, toolName })).resolves.toMatchObject({ approved: false });
  }
  await expect(check({ ...call, toolName: 'click', browserOrigin: null })).resolves.toMatchObject({ approved: false });
  await expect(check({ ...call, toolName: 'click', browserOrigin: null,
    browserAction: { readOnly: false, actionHints: ['Open details'] } })).resolves.toEqual({ approved: true });
  await expect(check({ ...call, toolName: 'click', browserOrigin: null,
    browserAction: { readOnly: false, actionHints: ['Delete item'] } })).resolves.toMatchObject({ approved: false });
  expect(ask).not.toHaveBeenCalled();
  expect(contextFor).not.toHaveBeenCalled();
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

it('masks credentials in every free-text row of a command delete card', async () => {
  const { ask, nativeDeleteApproval } = setup(false);
  const secret = 'password=fixture-secret-value';
  await nativeDeleteApproval.requestApproval({ mode: 'raw-command', command: `rm x # ${secret}`, cwd: `/work/${secret}`,
    reason: `unreadable: ${secret}` }, { turnId: 'run-1', signal, workspaceRoot: '/work' });
  const [[{ spec }]] = ask.mock.calls as unknown as [[{ spec: { details: { value: string }[] } }]];
  expect(spec.details).toHaveLength(3);
  expect(JSON.stringify(spec.details)).not.toContain('fixture-secret-value');
});

it('shows no spend card for a personal call the host marks as known free', async () => {
  const ask = vi.fn(async () => ({ confirmed: false as const, result: {} }));
  const { personalToolApproval } = createAgentPermissionApprovals({ humanConfirm: { ask }, surfaceExchanges: undefined, contextFor: () => context },
    { isKnownFreeCall: ({ input }) => input.cost_only === true });
  const call = { callId: '1', serverName: 'media', toolName: 'generate_video' };
  await expect(personalToolApproval.approve({ ...call, input: { cost_only: true } }, personal)).resolves.toEqual({ approved: true });
  await expect(personalToolApproval.approveUnattended!({ ...call, input: { cost_only: true } })).resolves.toEqual({ approved: true });
  expect(ask).not.toHaveBeenCalled();
  await expect(personalToolApproval.approve({ ...call, input: {} }, personal)).resolves.toMatchObject({ approved: false });
});
