import { expect, test, vi } from 'vitest';
import {
  CodexPersonalApprovals, codexAskingThreadParams, codexCanAsk, codexThreadAsks,
} from '../src/defs/codex/personal-tool-approval.js';

test.each([
  ['jini/0.167.0 (Mac OS)', true], ['jini/0.177.3', true], ['jini/1.0.0', true],
  ['jini/0.166.9', false], ['jini', false], [undefined, false],
])('asks only from the first release that names the tool: %s', (userAgent, expected) => {
  expect(codexCanAsk({ userAgent })).toBe(expected);
});

test('puts every personal server and per-tool override in prompt mode, leaving the host server alone', () => {
  const params = codexAskingThreadParams({ hostServerName: 'jini', config: { mcp_servers: {
    jini: { default_tools_approval_mode: 'approve' },
    mail: { tools: { send: { approval_mode: 'approve', note: null } } },
  } } })!;
  expect(params.config).toEqual({
    'mcp_servers.mail.default_tools_approval_mode': 'prompt',
    'mcp_servers.mail.tools': { send: { approval_mode: 'prompt' } },
  });
  expect(codexThreadAsks({ approvalPolicy: params.approvalPolicy })).toBe(true);
  expect(codexThreadAsks({ approvalPolicy: 'never' })).toBe(false);
  expect(codexAskingThreadParams({ hostServerName: 'jini', config: { mcp_servers: { 'a.b': {} } } })).toBeUndefined();
});

test('approves only a named tool call whose turn is still open', async () => {
  const approvals = new CodexPersonalApprovals();
  const turn = { conversationId: 'c', principalId: 'p', turnId: 't' };
  const meta = { codex_approval_kind: 'mcp_tool_call', tool_name: 'send', tool_params: { to: 'x' } };
  const approve = vi.fn(async () => ({ approved: true as const }));
  const ask = (params: Record<string, unknown>, port = approve) =>
    approvals.approve({ binding: { approval: { approve: port } }, params, callId: '1', turn });
  expect(await ask({ serverName: 'mail', _meta: {} })).toBe(false);
  expect(approve).not.toHaveBeenCalled();
  expect(await ask({ serverName: 'mail', _meta: meta })).toBe(true);
  expect(approve.mock.calls[0]).toMatchObject([{ serverName: 'mail', toolName: 'send', input: { to: 'x' } }, turn]);
  const late = ask({ serverName: 'mail', _meta: meta }, vi.fn(() => new Promise<never>(() => {})));
  approvals.endTurn();
  expect(await late).toBe(false);
});
