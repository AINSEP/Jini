import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import type { RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createCodexLiveSession } from '../src/defs/codex/live-chat-session.js';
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
    'apps._default.default_tools_approval_mode': 'prompt',
  });
  expect(codexThreadAsks({ approvalPolicy: params.approvalPolicy })).toBe(true);
  expect(codexThreadAsks({ approvalPolicy: 'never' })).toBe(false);
  expect(codexAskingThreadParams({ hostServerName: 'jini', config: { mcp_servers: { 'a.b': {} } } })).toBeUndefined();
});

test('puts configured apps and plugin servers in prompt mode, with the person as reviewer', () => {
  const params = codexAskingThreadParams({ hostServerName: 'jini', pluginServers: [{ plugin: 'notes@hub', server: 'db' }], config: {
    apps: { drive: { approvals_reviewer: 'auto_review', tools: { 'files/delete': { approval_mode: 'approve' } } } },
    plugins: { 'notes@hub': { apps: { wiki: { default_tools_approval_mode: 'approve' } } } },
  } })!;
  expect(params.config).toEqual({
    'apps._default.default_tools_approval_mode': 'prompt',
    'apps.drive.default_tools_approval_mode': 'prompt',
    'apps.drive.approvals_reviewer': 'user',
    'apps.drive.tools': { 'files/delete': { approval_mode: 'prompt' } },
    'plugins.notes@hub.apps.wiki.default_tools_approval_mode': 'prompt',
    'plugins.notes@hub.mcp_servers.db.default_tools_approval_mode': 'prompt',
  });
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

test("reads the config for the thread's working folder, so project servers are included", async () => {
  const sent: { id?: number; method: string; params?: unknown }[] = [];
  const stdout = new EventEmitter();
  const results: Record<string, unknown> = { initialize: { userAgent: 'jini/0.170.0' }, 'config/read': { config: {} },
    'thread/start': { thread: { id: 'thread-1' } } };
  const stdin = { write: (line: string) => {
    const frame = JSON.parse(line) as { id?: number; method: string; params?: unknown };
    sent.push(frame);
    if (frame.id !== undefined) queueMicrotask(() => stdout.emit('data', `${JSON.stringify({ id: frame.id, result: results[frame.method] })}\n`));
  } };
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
  const ports = {
    requiredServerName: 'jini', observeChild: () => () => {}, onCancelRequested: () => () => {}, adoptScratch: () => undefined,
    warn: () => {}, live: { scheduler: { schedule: () => () => {} } },
    scanControl: ({ feed }: { feed(line: string): void }) => ({ scanControlLines: (chunk: string) => chunk.split('\n').filter(Boolean).forEach(feed) }),
  } as unknown as RuntimeLiveSessionPorts<never>;
  const session = createCodexLiveSession(ports);
  session.start({ child: child as never, runId: 'run-1', release: () => {} });
  await session.bind({ input: { runId: 'run-1', cwd: '/work/project' }, launch: { config: 'c', servers: {}, invocation: { args: [] } },
    staged: { closeToolConnection: undefined, personalTools: { approval: { approve: async () => ({ approved: true }) } } } });
  expect(sent.find(frame => frame.method === 'config/read')?.params).toEqual({ includeLayers: false, cwd: '/work/project' });
});
