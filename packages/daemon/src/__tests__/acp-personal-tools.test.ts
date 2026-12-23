import { describe, expect, it, vi } from 'vitest';
import type { PersonalToolApprovalPort } from '@jini-ai/core';
import { acpPersonalToolPermission } from '../agent-executor/acp-personal-tools.js';
import type { AcpPermissionRequest } from '../ports/agent-runtime-sessions.js';

const request = (title: string, toolInput: unknown = { to: 'someone' }): AcpPermissionRequest => ({
  requestId: 1, sessionId: 's', rawParams: {}, toolCall: { toolCallId: 'call-1', title },
  options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }],
  ...(toolInput === undefined ? {} : { toolInput }),
});
const handler = (approve: PersonalToolApprovalPort['approve']) => acpPersonalToolPermission({
  servers: [{ serverName: 'mail', toolPrefix: 'mail_' }], binding: { approval: { approve } },
  turn: { chatId: 'c', principalId: 'p', turnId: 't' },
});

describe('acpPersonalToolPermission', () => {
  it('asks the port and allows only that call', async () => {
    const approve = vi.fn<PersonalToolApprovalPort['approve']>(async () => ({ approved: true }));
    await expect(handler(approve)(request('mail_send'))).resolves.toEqual({ outcome: 'selected', optionId: 'once' });
    expect(approve.mock.calls[0]?.[0]).toEqual({ serverName: 'mail', toolName: 'send', callId: 'call-1', input: { to: 'someone' } });
    expect(approve.mock.calls[0]?.[1]).toMatchObject({ conversationId: 'c', principalId: 'p', turnId: 't' });
  });

  it('denies when the port fails or the arguments were never shown', async () => {
    const rejected = { outcome: 'selected', optionId: 'no' };
    await expect(handler(async () => { throw new Error('down'); })(request('mail_send'))).resolves.toEqual(rejected);
    await expect(handler(async () => ({ approved: true }))(request('mail_send', null))).resolves.toEqual(rejected);
  });

  it('leaves other requests to the host', () => {
    expect(handler(async () => ({ approved: true }))(request('bash'))).toBeUndefined();
  });
});
