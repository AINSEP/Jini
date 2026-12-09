import { expect, it, vi } from 'vitest';
import { CommandRefusal } from '../command-refusal.js';
import { buildToolIndex, handleToolCall } from '../tool-protocol.js';

function runWithFailure(error: unknown) {
  const tools = buildToolIndex({ tools: [{
    name: 'request_approval', description: 'Request approval.', inputSchema: { type: 'object' },
    handler: () => { throw error; },
  }] });
  return handleToolCall({ name: 'request_approval', tools, ctx: {
    baseUrl: 'https://fixture.test', fetchImpl: fetch, authHeaders: { Authorization: 'Bearer bare-run-credential' },
  } });
}

it('preserves a genuine refusal thrown by an independent copy of the MCP package', async () => {
  vi.resetModules();
  const { CommandRefusal: OtherCopy } = await import('../command-refusal.js');
  expect(OtherCopy).not.toBe(CommandRefusal);
  const refusal = new OtherCopy({ code: 'NEEDS_APPROVAL', message: 'The owner must approve this change.', userAction: 'Open approvals. bare-run-credential' });
  expect(refusal).not.toBeInstanceOf(CommandRefusal);

  await expect(runWithFailure(refusal)).resolves.toEqual({
    isError: true,
    content: [{ type: 'text', text: 'The owner must approve this change.\nOpen approvals. [redacted]' }],
    structuredContent: { code: 'NEEDS_APPROVAL', message: 'The owner must approve this change.', userAction: 'Open approvals. [redacted]' },
  });
});

it('does not expose an ordinary exception that only calls itself a CommandRefusal', async () => {
  const impostor = Object.assign(new Error('private exception details'), {
    name: 'CommandRefusal', code: 'NEEDS_APPROVAL', userAction: 'private owner details',
  });

  const result = await runWithFailure(impostor);
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain('private');
});
