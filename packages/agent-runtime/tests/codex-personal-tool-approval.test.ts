import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import type { PersonalToolApprovalPort } from '@jini-ai/core';
import type { DeleteApprovalPort, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';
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

async function openSession(cwd: string, nativeDeleteApproval?: DeleteApprovalPort, {
  args = [], resume = false, personal = true, userAgent = 'jini/0.170.0', policy, approval = { approve: async () => ({ approved: true as const }) },
}: { args?: string[]; resume?: boolean; personal?: boolean; userAgent?: string; policy?: string; approval?: PersonalToolApprovalPort } = {}) {
  const sent: { id?: number; method: string; params?: unknown }[] = [];
  const stdout = new EventEmitter();
  const results: Record<string, unknown> = { 'turn/start': { turn: { id: 't' } }, initialize: { userAgent }, 'config/read': { config: { approval_policy: policy } } };
  const stdin = { write: (line: string) => {
    const frame = JSON.parse(line) as { id?: number; method: string; params?: unknown };
    sent.push(frame);
    if (!frame.method || frame.id === undefined) return;
    const settings = frame.params as { approvalPolicy?: unknown } | undefined;
    const result = frame.method === 'thread/start' || frame.method === 'thread/resume'
      ? { thread: { id: 'thread-1' }, approvalPolicy: settings?.approvalPolicy } : results[frame.method];
    queueMicrotask(() => stdout.emit('data', `${JSON.stringify({ id: frame.id, result })}\n`));
  } };
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
  const ports = {
    requiredServerName: 'jini', chat: { principalId: 'person', chatId: 'chat' },
    observeChild: () => () => {}, onCancelRequested: () => () => {}, adoptScratch: () => undefined,
    warn: () => {}, live: { scheduler: { schedule: () => () => {} } },
    scanControl: ({ feed }: { feed(line: string): void }) => ({ scanControlLines: (chunk: string) => chunk.split('\n').filter(Boolean).forEach(feed) }),
  } as unknown as RuntimeLiveSessionPorts<never>;
  const session = createCodexLiveSession(ports);
  session.start({ child: child as never, runId: 'run-1', release: () => {} });
  const bound = await session.bind({ input: { runId: 'run-1', cwd, ...(resume ? { resumeSessionId: 'thread-1' } : {}) }, launch: { config: 'c', servers: {}, invocation: { args } },
    staged: { closeToolConnection: undefined, ...(nativeDeleteApproval ? { nativeDeleteApproval } : {}), ...(personal ? { personalTools: { approval } } : {}) } });
  const feed = (frame: object) => stdout.emit('data', JSON.stringify(frame) + '\n');
  return { sent, feed, turn: bound!.turn };
}

test('forwards personal results with the connection used for subsequent approvals', async () => {
  const approve = vi.fn<PersonalToolApprovalPort['approve']>(async () => ({ approved: true }));
  const observeResult = vi.fn<NonNullable<PersonalToolApprovalPort['observeResult']>>();
  const { feed, turn } = await openSession(process.cwd(), undefined, { approval: { approve, observeResult } });
  turn.attach({ stdout() {}, stderr() {}, fail() {}, finish: async () => {} });
  turn.dispatch!({ prompt: 'inspect', imagePaths: [] });
  const params = { threadId: 'thread-1', turnId: 't' };
  feed({ method: 'turn/started', params: { ...params, turn: { id: 't' } } });
  const server = 'ainsep-browser';
  const input = { tabId: 1, query: 'Next' };
  const result = { content: [], structuredContent: { tabId: 1, matches: [{ ref: 'element:1', label: 'Next' }] } };
  feed({ method: 'item/completed', params: { ...params, item: {
    id: 'find', type: 'mcpToolCall', server, tool: 'browser_find', arguments: input, result,
  } } });
  feed({ id: 80, method: 'mcpServer/elicitation/request', params: {
    ...params, serverName: server, _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'browser_click', tool_params: { tabId: 1, ref: 'element:1' } },
  } });
  await vi.waitFor(() => expect(approve).toHaveBeenCalledOnce());
  expect(observeResult).toHaveBeenCalledWith(expect.objectContaining({
    connection: approve.mock.calls[0]![0].connection, serverName: server, toolName: 'browser_find', input,
  }), { ...result, isError: false });
});

test("reads the config for the thread's working folder, so project servers are included", async () => {
  const cwd = process.cwd();
  const { sent } = await openSession(cwd);
  expect(sent.find(frame => frame.method === 'config/read')?.params).toEqual({ includeLayers: false, cwd });
});

test('only owner requests can approve a command or the announced file deletions', async () => {
  const requestApproval = vi.fn().mockResolvedValueOnce({ approved: false }).mockResolvedValueOnce({ approved: true });
  const { turn, feed, sent } = await openSession(process.cwd(), { requestApproval });
  turn.attach({ stdout() {}, stderr() {}, fail() {}, finish: async () => {} });
  turn.dispatch!({ prompt: 'clean', imagePaths: [] });
  const params = { threadId: 'thread-1', turnId: 't' };
  feed({ method: 'turn/started', params: { ...params, turn: { id: 't' } } });
  const method = 'item/commandExecution/requestApproval';
  feed({ id: 90, method, params: { ...params, command: 'rm a', turnId: 'other' } });
  feed({ id: 91, method, params: { ...params, command: 'rm a' } });
  await vi.waitFor(() => expect(sent).toContainEqual({ id: 91, result: { decision: 'decline' } }));
  expect(sent).toContainEqual({ id: 90, result: { decision: 'decline' } });
  const changes = ['first', 'second'].map(path => ({ path, kind: { type: 'delete' } }));
  feed({ method: 'item/started', params: { ...params, item: { id: 'files', type: 'fileChange', changes } } });
  feed({ id: 92, method: 'item/fileChange/requestApproval', params: { ...params, itemId: 'files' } });
  await vi.waitFor(() => expect(sent).toContainEqual({ id: 92, result: { decision: 'accept' } }));
  expect(requestApproval).toHaveBeenCalledTimes(2);
  expect(requestApproval.mock.calls[1]![0].targets).toHaveLength(2);
});

test('a directory approval releases ordinary deletes but declines additional command permissions', async () => {
  const cwd = process.cwd();
  const requestApproval = vi.fn(async () => ({ approved: true, allowDirectoryForTurn: cwd }));
  const { turn, feed, sent } = await openSession(cwd, { requestApproval });
  turn.attach({ stdout() {}, stderr() {}, fail() {}, finish: async () => {} });
  turn.dispatch!({ prompt: 'clean', imagePaths: [] });
  const owner = { threadId: 'thread-1', turnId: 't' };
  feed({ method: 'turn/started', params: { ...owner, turn: { id: 't' } } });
  const method = 'item/commandExecution/requestApproval';
  for (const [id, decision, extra] of [
    [93, 'accept', {}],
    [94, 'accept', { kind: 'command', proposedNetworkPolicyAmendments: [] }],
    [95, 'decline', { additionalPermissions: { network: { enabled: true } } }],
    [96, 'decline', { networkApprovalContext: { host: 'example.test', protocol: 'https' } }],
    [97, 'decline', { reason: 'Requires network access for the requested command.' }],
    [98, 'accept', { proposedExecpolicyAmendment: ['rm', 'draft.txt'] }],
  ] as const) {
    feed({ id, method, params: { ...owner, itemId: String(id), command: 'rm draft.txt', ...extra } });
    await vi.waitFor(() => expect(sent).toContainEqual({ id, result: { decision } }));
  }
  expect(requestApproval).toHaveBeenCalledOnce();
});

test.each([
  { policy: 'on-request', personal: false, decision: 'accept' },
  { policy: 'untrusted', args: ['-c', 'approval_policy="never"'], resume: true, decision: 'accept' },
  { policy: 'untrusted', decision: 'decline' },
])('keeps the owner policy for ordinary commands and the edit portion of a patch (%j)', async ({ decision, ...settings }) => {
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: true }));
  const { turn, feed, sent } = await openSession(process.cwd(), { requestApproval }, settings);
  turn.attach({ stdout() {}, stderr() {}, fail() {}, finish: async () => {} });
  turn.dispatch!({ prompt: 'update files', imagePaths: [] });
  const owner = { threadId: 'thread-1', turnId: 't' };
  feed({ method: 'turn/started', params: { ...owner, turn: { id: 't' } } });
  for (const [id, extra, expected] of [
    [101, {}, decision],
    [102, { grantRoot: '/other' }, 'decline'],
    [103, { kind: 'stdin' }, 'decline'],
    [104, { reason: 'Retry without the sandbox.' }, 'decline'],
    [105, { additionalPermissions: {} }, 'decline'],
    [106, { networkApprovalContext: {} }, 'decline'],
  ] as const) {
    feed({ id, method: 'item/commandExecution/requestApproval', params: { ...owner, command: 'npm test', ...extra } });
    await vi.waitFor(() => expect(sent).toContainEqual({ id, result: { decision: expected } }));
  }
  const edit = { path: 'current.txt', kind: { type: 'update' } };
  const deletion = { path: 'obsolete.txt', kind: { type: 'delete' } };
  for (const [id, changes, extra, expected] of [
    [107, [edit], {}, decision],
    [108, [edit, deletion], {}, decision],
    [109, [edit], { grantRoot: '/other' }, 'decline'],
  ] as const) {
    const itemId = String(id);
    feed({ method: 'item/started', params: { ...owner, item: { id: itemId, type: 'fileChange', changes } } });
    feed({ id, method: 'item/fileChange/requestApproval', params: { ...owner, itemId, ...extra } });
    await vi.waitFor(() => expect(sent).toContainEqual({ id, result: { decision: expected } }));
  }
  expect(requestApproval).toHaveBeenCalledOnce();
  expect(requestApproval.mock.calls[0]?.[0]).toMatchObject({ mode: 'targets', targets: [{ requestedPath: expect.stringMatching(/obsolete\.txt$/) }] });
});

test.each([undefined, 'on-request', 'never'])(
  'ordinary commands are accepted without a card and refused deletes are declined (policy %s)', async policy => {
    const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: false }));
    const { turn, feed, sent } = await openSession(process.cwd(), { requestApproval }, { ...(policy ? { policy } : {}) });
    turn.attach({ stdout() {}, stderr() {}, fail() {}, finish: async () => {} });
    turn.dispatch!({ prompt: 'work', imagePaths: [] });
    const owner = { threadId: 'thread-1', turnId: 't' };
    feed({ method: 'turn/started', params: { ...owner, turn: { id: 't' } } });
    const commands = ["/bin/zsh -lc 'git log'", "bash -lc 'cd x && ls'", 'npm run build', 'echo "rm x"'];
    for (const [id, command] of commands.entries()) {
      feed({ id: 200 + id, method: 'item/commandExecution/requestApproval', params: { ...owner, command } });
      await vi.waitFor(() => expect(sent).toContainEqual({ id: 200 + id, result: { decision: 'accept' } }));
    }
    expect(requestApproval).not.toHaveBeenCalled();
    feed({ id: 300, method: 'item/commandExecution/requestApproval', params: { ...owner, command: "bash -lc 'rm a'" } });
    await vi.waitFor(() => expect(sent).toContainEqual({ id: 300, result: { decision: 'decline' } }));
    expect(requestApproval).toHaveBeenCalledOnce();
    expect(requestApproval.mock.calls[0]?.[0]).toMatchObject({ mode: 'raw-command', command: "bash -lc 'rm a'" });
  });

test('service and git deletes are asked about, and their harmless forms are accepted without a card', async () => {
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: false }));
  const { turn, feed, sent } = await openSession(process.cwd(), { requestApproval });
  turn.attach({ stdout() {}, stderr() {}, fail() {}, finish: async () => {} });
  turn.dispatch!({ prompt: 'work', imagePaths: [] });
  const owner = { threadId: 'thread-1', turnId: 't' };
  feed({ method: 'turn/started', params: { ...owner, turn: { id: 't' } } });
  const answer = async (id: number, command: string, decision: string) => {
    feed({ id, method: 'item/commandExecution/requestApproval', params: { ...owner, command } });
    await vi.waitFor(() => expect(sent).toContainEqual({ id, result: { decision } }));
  };
  const harmless = ['aws s3 sync . s3://b', 'docker run --rm alpine true', 'docker compose down', 'kubectl get pods',
    'psql -c "SELECT 1"', "grep 'DROP TABLE' file", 'git restore --staged a', 'helm uninstall r --dry-run'];
  for (const [index, command] of harmless.entries()) await answer(400 + index, command, 'accept');
  expect(requestApproval).not.toHaveBeenCalled();
  const deletes = ["bash -lc 'aws s3 rm s3://b/k'", 'docker volume rm v', 'kubectl delete pod p',
    "bash -lc 'echo \"DROP TABLE t\" | psql'", 'redis-cli FLUSHDB', 'git reset --hard'];
  for (const [index, command] of deletes.entries()) await answer(500 + index, command, 'decline');
  expect(requestApproval.mock.calls.map(([proposal]) => proposal)).toMatchObject(
    deletes.map(command => ({ mode: 'raw-command', command })));
});
