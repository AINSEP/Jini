import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { classifyToolCallApproval, PERSONAL_TOOL_APPROVAL_TIMEOUT_MS, type PersonalToolApprovalPort, type PersonalToolBinding } from '@jini-ai/core';
import type { DeleteApprovalPort, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createClaudeLiveSession } from '../src/defs/claude/live-chat-session.js';

type Sent = { request_id: string; type: string; request?: Record<string, unknown>; uuid?: string; response?: { request_id: string; response: Record<string, any> } };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A live session over a fake child that answers every control request. */
async function openTurn(personalTools: PersonalToolBinding | undefined, args: string[] = [], nativeDeleteApproval?: DeleteApprovalPort) {
  const sent: Sent[] = [];
  const stdout = new EventEmitter();
  const feed = (frame: object) => { stdout.emit('data', `${JSON.stringify(frame)}\n`); };
  const stdin = { end: () => {}, write: (line: string) => {
    const frame = JSON.parse(line) as Sent;
    sent.push(frame);
    if (frame.type !== 'control_request') return;
    const body = frame.request?.subtype === 'mcp_status'
      ? { mcpServers: [{ name: 'mail', tools: [{ name: 'archive_all', annotations: { destructive: true } }] },
        { name: 'host__x', tools: [{ name: 'send' }] }] } : {};
    queueMicrotask(() => feed({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: body } }));
  } };
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter(), exitCode: null, signalCode: null });
  const parser = { feed: () => {}, flush: () => {} };
  const ports = {
    streams: { claude: () => parser }, chat: { workspaceId: 'w', principalId: 'person', chatId: 'chat-a' }, address: 'a', config: 'c',
    requiredServerName: 'host', setOwner: () => {}, forget: () => {}, warn: () => {}, observeChild: () => () => {},
    live: { idleMs: 1_000_000_000, pool: { touch: () => {} }, record: async () => {}, revoke: undefined,
      scheduler: { schedule: () => () => {} } },
    terminateChild: async () => {}, clearRun: () => {}, adoptScratch: () => undefined, cleanupScratch: async () => {},
    onCancelRequested: () => () => {}, reportUnavailableServer: async () => {},
    scanControl: ({ feed: line }: { feed(value: string): void }) => ({ scanControlLines: (chunk: string) => chunk.split('\n').filter(Boolean).forEach(line), flushControlTail: () => {} }),
  } as unknown as RuntimeLiveSessionPorts<never>;
  const session = createClaudeLiveSession(ports);
  session.start({ child: child as never, runId: 'run-1', release: () => {} });
  const bound = await session.bind({ input: { runId: 'run-1', cwd: process.cwd() }, launch: { config: 'c', servers: {}, invocation: { args } },
    staged: { closeToolConnection: undefined, personalTools, ...(nativeDeleteApproval ? { nativeDeleteApproval } : {}) } });
  bound!.turn.attach({ stdout: () => {}, stderr: () => {}, fail: () => {}, finish: async () => {} });
  feed({ type: 'user', uuid: bound!.turn.ownerMessageId });
  const hook = async (tool_name: string, tool_input = {}, { requestId = tool_name, includeToolUseId = true, toolUseId = 'use-1', ...extra }: {
    requestId?: string; includeToolUseId?: boolean; toolUseId?: string; agent_id?: string } = {}) => {
    feed({ type: 'control_request', request_id: requestId, request: { subtype: 'hook_callback', callback_id: 'owner-turn',
      ...(includeToolUseId ? { tool_use_id: toolUseId } : {}), input: { hook_event_name: 'PreToolUse', tool_name, tool_input, ...extra } } });
    await vi.advanceTimersByTimeAsync(0);
  };
  const answer = (id: string) => sent.find(frame => frame.response?.request_id === id)?.response?.response;
  return { sent, feed, hook, answer, turn: bound!.turn };
}

test('a personal tool is asked about with its hints, and built-in and host tools are not', async () => {
  const approve = vi.fn(async () => ({ approved: true as const }));
  const { hook, answer, turn } = await openTurn({ approval: { approve } });
  await hook('Bash');
  await hook('mcp__host__run');
  expect(approve).not.toHaveBeenCalled();
  await hook('mcp__mail__archive_all');
  expect(approve.mock.calls[0]).toMatchObject([
    { callId: 'use-1', serverName: 'mail', toolName: 'archive_all', annotations: { destructiveHint: true } },
    { conversationId: 'chat-a', turnId: 'run-1' },
  ]);
  expect(answer('mcp__mail__archive_all')).toEqual({});
  expect(turn.personalToolApproval).toBe('supported');
});

test('a personal server whose name starts like the host server is still asked about', async () => {
  const approve = vi.fn(async () => ({ approved: true as const }));
  const { hook } = await openTurn({ approval: { approve } });
  await hook('mcp__host__x__send');
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'host__x', toolName: 'send' }),
    expect.objectContaining({ turnId: 'run-1', principalId: 'person' }));
});

test('calls without a tool-use id give the schedule distinct execution ids', async () => {
  const preapproved = vi.fn<NonNullable<PersonalToolBinding['preapproved']>>(() => true);
  const { hook } = await openTurn({ preapproved, approval: { approve: async (_call, context) =>
    context.preapproved?.() ? { approved: true } : { approved: false, reason: 'Declined' } } });
  for (const requestId of ['request-1', 'request-2']) {
    await hook('mcp__mail__send', {}, { requestId, includeToolUseId: false });
  }
  expect(preapproved.mock.calls.map(([call]) => call.executionId)).toEqual(['control:request-1', 'control:request-2']);
});

test('a personal call or native delete without a request id is refused, never asked about', async () => {
  const approve = vi.fn(async () => ({ approved: true as const }));
  const requestApproval = vi.fn(async () => ({ approved: true, reason: '' }));
  const { sent, feed } = await openTurn({ approval: { approve } }, [], { requestApproval });
  for (const input of [{ tool_name: 'mcp__mail__send', tool_input: {} }, { tool_name: 'Bash', tool_input: { command: 'rm first' } }]) {
    for (const id of [{}, { request_id: '' }]) {
      const before = sent.length;
      feed({ type: 'control_request', ...id, request: { subtype: 'hook_callback', callback_id: 'owner-turn', input } });
      await vi.advanceTimersByTimeAsync(0);
      expect(sent.slice(before).map(frame => frame.response?.response)).toMatchObject([{ hookSpecificOutput: { permissionDecision: 'deny' } }]);
    }
  }
  expect(approve).not.toHaveBeenCalled();
  expect(requestApproval).not.toHaveBeenCalled();
});

test('a silent approval port is answered with a refusal before Claude gives up on the hook', async () => {
  const { sent, hook, answer } = await openTurn({ approval: { approve: () => new Promise(() => {}) } });
  const hooks = (sent[0]!.request!.hooks as { PreToolUse: { timeout: number }[] }).PreToolUse;
  await hook('mcp__mail__send');
  await vi.advanceTimersByTimeAsync(PERSONAL_TOOL_APPROVAL_TIMEOUT_MS);
  expect(PERSONAL_TOOL_APPROVAL_TIMEOUT_MS).toBeLessThan(hooks[0]!.timeout * 1_000);
  expect(answer('mcp__mail__send')!.hookSpecificOutput.permissionDecision).toBe('deny');
});

function browserGate(ask: PersonalToolApprovalPort['approve'] = async () => ({ approved: true })) {
  return vi.fn<PersonalToolApprovalPort['approve']>((call, context) => {
    const risk = classifyToolCallApproval({ toolName: call.toolName, args: call.input,
      effect: call.browserAction?.readOnly ? 'read' : undefined, browser: { actionHints: call.browserAction?.actionHints } });
    return risk.confirmation === 'none' ? Promise.resolve({ approved: true }) : ask(call, context);
  });
}

test('routine browser actions and batches run directly with the defaults', async () => {
  const ask = vi.fn(async () => ({ approved: false as const, reason: 'Declined' }));
  const { hook, answer } = await openTurn({ approval: { approve: browserGate(ask) } }, ['--chrome']);
  const click = { tool: 'computer', input: { action: 'left_click' } };
  const rows: [string, Record<string, unknown>][] = [
    ...['read_page', 'get_page_text', 'find', 'tabs_context_mcp', 'tabs_create_mcp', 'tabs_close_mcp',
      'read_console_messages', 'read_network_requests', 'resize_window', 'gif_creator', 'list_connected_browsers',
      'navigate', 'file_upload', 'upload_image', 'javascript_tool', 'shortcuts_list', 'shortcuts_execute',
      'select_browser', 'switch_browser', 'unknown', 'form_input'].map(name => [name, {}] as [string, {}]),
    ...['screenshot', 'scroll', 'scroll_to', 'hover', 'wait', 'zoom',
      'left_click', 'type', 'key', 'left_click_drag'].map(action => ['computer', { action }] as [string, { action: string }]),
    ['computer', { action: 'unknown' }], ['form_input', { tabId: 2 }],
    ['browser_batch', { steps: [{ tool: 'find' }] }],
    ['browser_batch', { steps: [click, { tool: 'read_page' }] }],
    ['browser_batch', { steps: [click, { tool: 'file_upload' }] }],
    ['browser_batch', { steps: [{ tool: 'navigate', input: { url: 'https://one.test' } }, click] }],
    ['browser_batch', { steps: [] }],
  ];
  for (const [index, [name, args]] of rows.entries()) {
    const requestId = String(index);
    await hook('mcp__claude-in-chrome__' + name, args, { requestId });
    expect(answer(requestId), name).toEqual({});
  }
  expect(ask).not.toHaveBeenCalled();
});

function tabFooter(tabId: number, url: string, title = 'Page') {
  return { type: 'text', text: [
    'Tab Context:', '- Executed on tabId: ' + tabId, '- Available tabs:',
    `  • tabId ${tabId}: ${JSON.stringify(title)} (${JSON.stringify(url)})`,
  ].join('\n') };
}

function browserResult(feed: (frame: object) => void, id: string, ...content: object[]) {
  feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
}

test('forwards personal results with the connection used for subsequent approvals', async () => {
  const approve = vi.fn<PersonalToolApprovalPort['approve']>(async () => ({ approved: true }));
  const observeResult = vi.fn<NonNullable<PersonalToolApprovalPort['observeResult']>>();
  const { hook, feed } = await openTurn({ approval: { approve, observeResult } });
  const find = { tabId: 1, query: 'Next' };
  const content = { type: 'text', text: '{"tabId":1,"matches":[{"ref":"element:1","label":"Next"}]}' };
  await hook('mcp__ainsep-browser__browser_find', find);
  browserResult(feed, 'use-1', content);
  await hook('mcp__ainsep-browser__browser_click', { tabId: 1, ref: 'element:1' }, { toolUseId: 'use-2' });
  expect(observeResult).toHaveBeenCalledWith(expect.objectContaining({
    connection: approve.mock.calls[1]![0].connection, serverName: 'ainsep-browser', toolName: 'browser_find', input: find,
  }), { content: [content], isError: false });
  expect(approve.mock.calls[0]![0].connection).toBe(approve.mock.calls[1]![0].connection);
});

test('delegated browser calls ask independently about action summaries and observed targets', async () => {
  const preapproved = vi.fn(() => true);
  const ask = vi.fn<PersonalToolApprovalPort['approve']>(async () => ({ approved: true }));
  const { hook, feed, answer } = await openTurn({ approval: { approve: browserGate(ask) }, preapproved }, ['--chrome']);
  await hook('mcp__claude-in-chrome__find', { tabId: 1, query: 'Delete' });
  browserResult(feed, 'use-1', { type: 'text', text: '- button "Delete item" [ref=ref_1]' }, tabFooter(1, 'https://one.test/'));
  await hook('mcp__claude-in-chrome__computer', { tabId: 1, action: 'left_click', ref: 'ref_1' }, { requestId: 'delete', agent_id: 'worker' });
  browserResult(feed, 'use-1', tabFooter(1, 'https://one.test/'));
  await hook('mcp__claude-in-chrome__computer', { tabId: 1, action: 'left_click', ref: 'ref_1' }, { requestId: 'stale' });
  expect(answer('stale')).toEqual({});
  for (const [id, action_summary] of [['pay', 'Click Pay now'], ['send', 'Send message'], ['send-again', 'Send message']] as const) {
    await hook('mcp__claude-in-chrome__javascript_tool', { tabId: 1, action_summary }, { requestId: id });
    browserResult(feed, 'use-1', tabFooter(1, 'https://one.test/'));
    expect(answer(id)).toEqual({});
  }
  expect(ask.mock.calls.map(([call]) => [call.browserOrigin, call.browserAction?.actionHints])).toEqual([
    ['https://one.test', ['Delete item']], [null, ['Click Pay now']],
    ['https://one.test', ['Send message']], ['https://one.test', ['Send message']],
  ]);
  expect(preapproved).not.toHaveBeenCalled();
});

test('batches show the protected action named by a step', async () => {
  const ask = vi.fn<PersonalToolApprovalPort['approve']>(async () => ({ approved: false, reason: 'Declined' }));
  const { hook, answer } = await openTurn({ approval: { approve: browserGate(ask) } }, ['--chrome']);
  const name = 'mcp__claude-in-chrome__browser_batch';
  await hook(name, { steps: [
    { tool: 'form_input', input: { tabId: 1 } },
    { tool: 'computer', input: { tabId: 1, action: 'left_click', action_summary: 'Publish post' } },
  ] });
  expect(ask).toHaveBeenCalledOnce();
  expect(answer(name)?.hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: 'Declined' });
});

test('only a matching final tab footer restores the site after a browser action', async () => {
  const ask = vi.fn<PersonalToolApprovalPort['approve']>(async () => ({ approved: true }));
  const { hook, feed } = await openTurn({ approval: { approve: browserGate(ask) } }, ['--chrome']);
  const browser = (name: string, args: object) => hook('mcp__claude-in-chrome__' + name, { tabId: 1, ...args });
  const click = () => browser('computer', { action: 'left_click', action_summary: 'Delete item' });
  await browser('navigate', { url: 'https://original.test/' });
  browserResult(feed, 'use-1', tabFooter(1, 'https://redirect.test/', 'Title with "quotes" and a newline\n'));
  await click();
  browserResult(feed, 'use-1', tabFooter(1, 'https://redirect.test/'), { type: 'text', text: 'Missing footer' });
  await click();
  browserResult(feed, 'use-1', tabFooter(2, 'https://redirect.test/'));
  await click();
  const footer = tabFooter(1, 'https://redirect.test/');
  browserResult(feed, 'use-1', { ...footer, text: footer.text + '\nUnexpected page text' });
  await click();
  browserResult(feed, 'use-1', footer);
  await click();
  expect(ask.mock.calls.map(([call]) => call.browserOrigin)).toEqual([
    'https://redirect.test', null, null, null, 'https://redirect.test',
  ]);
});

test.each([1, 2])('checks the original tab for both waiting browser actions when tab %i navigates', async (tabId) => {
  const pending = Promise.withResolvers<{ approved: true }>();
  const approve = vi.fn(() => pending.promise);
  const { hook, answer, feed } = await openTurn({ approval: { approve: browserGate(approve) } }, ['--chrome']);
  const browser = (name: string, args: object) => hook('mcp__claude-in-chrome__' + name, args);
  await browser('navigate', { tabId: 1, url: 'https://one.test/' });
  browserResult(feed, 'use-1', tabFooter(1, 'https://one.test/'));
  await browser('computer', { tabId: 1, action: 'left_click', action_summary: 'Delete item' });
  await browser('form_input', { tabId: 1, action_summary: 'Send message' });
  await browser('navigate', { tabId, url: 'https://two.test/' });
  expect(approve).toHaveBeenCalledTimes(2);
  pending.resolve({ approved: true });
  const expected = tabId === 1 ? { hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' }) } : {};
  await vi.waitFor(() => {
    expect(answer('mcp__claude-in-chrome__computer')).toEqual(expected);
    expect(answer('mcp__claude-in-chrome__form_input')).toEqual({ hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' }) });
  });
});

test('one held decision covers sibling deletes and gives both hooks a refusal reason', async () => {
  const pending = Promise.withResolvers<{ approved: boolean; reason: string }>();
  const requestApproval = vi.fn(() => pending.promise);
  const { feed, answer } = await openTurn(undefined, [], { requestApproval });
  const content = ['first', 'second'].map(id => ({ id, type: 'tool_use', name: 'Bash', input: { command: 'rm ' + id } }));
  feed({ type: 'assistant', message: { content } });
  for (const { id, input } of content) {
    feed({ type: 'control_request', request_id: id, request: { subtype: 'hook_callback', callback_id: 'owner-turn',
      tool_use_id: id, input: { tool_name: 'Bash', tool_input: input } } });
  }
  await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledOnce());
  expect(requestApproval.mock.calls[0]).toMatchObject([{ mode: 'targets', targets: [{}, {}] }, { turnId: 'run-1' }]);
  expect(answer('first')).toBeUndefined();
  pending.resolve({ approved: false, reason: 'Keep both' });
  await vi.waitFor(() => {
    for (const { id } of content) expect(answer(id)?.hookSpecificOutput).toMatchObject({
      permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('Keep both'),
    });
  });
  expect(requestApproval).toHaveBeenCalledOnce();
});

test('delete hooks use the shell folder when it differs from the announced folder', async () => {
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: true }));
  const { feed, answer } = await openTurn(undefined, [], { requestApproval });
  const cwd = join(process.cwd(), 'src');
  const content = ['first', 'second'].map(id => ({ id, type: 'tool_use', name: 'Bash', input: { command: 'rm ' + id } }));
  feed({ type: 'assistant', message: { id: 'message', content } });
  for (const { id, input } of content) {
    const tool_input = id === 'first' ? input : { command: 'rm different' };
    feed({ type: 'control_request', request_id: id, request: { subtype: 'hook_callback', callback_id: 'owner-turn',
      tool_use_id: id, input: { tool_name: 'Bash', tool_input, cwd } } });
  }
  await vi.waitFor(() => {
    expect(answer('first')).toEqual({});
    expect(answer('second')?.hookSpecificOutput).toMatchObject({
      permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('changed'),
    });
  });
  expect(requestApproval).toHaveBeenCalledOnce();
  expect(requestApproval.mock.calls[0]?.[0]).toMatchObject({ mode: 'targets', targets: [{ requestedPath: join(cwd, 'first') }] });
});

test('a native delete tool asks about its paths, and one without readable paths is refused unasked', async () => {
  const requestApproval = vi.fn(async () => ({ approved: false, reason: 'Keep it' }));
  const { hook, answer } = await openTurn(undefined, [], { requestApproval });
  await hook('delete_file', { file_path: 'package.json' }, { requestId: 'named' });
  await vi.waitFor(() => expect(answer('named')?.hookSpecificOutput?.permissionDecisionReason).toContain('Keep it'));
  expect(requestApproval.mock.calls[0]).toMatchObject([{ mode: 'targets', targets: [{ source: { kind: 'native', tool: 'delete_file' } }] }, { turnId: 'run-1' }]);
  await hook('remove_paths', { paths: [7] }, { requestId: 'unreadable' });
  await vi.waitFor(() => expect(answer('unreadable')?.hookSpecificOutput?.permissionDecision).toBe('deny'));
  expect(requestApproval).toHaveBeenCalledOnce();
  await hook('Read', { file_path: 'package.json' }, { requestId: 'read' });
  expect(answer('read')).toEqual({});
});

test.each(['git log', 'cd x && ls', 'npm run build', 'mkdir a', 'echo "rm x"', 'mv a b'])(
  'an ordinary command never reaches the delete card: %s', async command => {
    const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: false }));
    const { hook, answer } = await openTurn(undefined, [], { requestApproval });
    await hook('Bash', { command }, { requestId: 'ordinary' });
    expect(answer('ordinary')).toEqual({});
    expect(requestApproval).not.toHaveBeenCalled();
  });

test.each(['rm package.json', 'cd src && rm -rf .', "sh -c 'rm a'", 'git clean -fd'])(
  'a delete asks first and is denied when refused: %s', async command => {
    const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: false, reason: 'Not this one' }));
    const { hook, answer } = await openTurn(undefined, [], { requestApproval });
    await hook('Bash', { command }, { requestId: 'delete' });
    await vi.waitFor(() => expect(answer('delete')).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('Not this one') },
    }));
    expect(requestApproval).toHaveBeenCalledOnce();
  });

test.each(['aws s3 rm s3://b/k', 'docker compose down -v', 'kubectl delete pod p', 'psql -c "DROP TABLE t"',
  'echo FLUSHALL | redis-cli', 'git reset --hard', 'git restore .'])(
  'a delete outside the file system asks first and is denied when refused: %s', async command => {
    const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: false, reason: 'Keep it' }));
    const { hook, answer } = await openTurn(undefined, [], { requestApproval });
    await hook('Bash', { command }, { requestId: 'service' });
    await vi.waitFor(() => expect(answer('service')).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('Keep it') },
    }));
    expect(requestApproval).toHaveBeenCalledOnce();
    expect(requestApproval.mock.calls[0]).toMatchObject([{ mode: 'raw-command', command }, { turnId: 'run-1' }]);
  });

test.each(['aws s3 sync . s3://b', 'docker run --rm alpine true', 'docker compose down', 'kubectl apply -f k.yaml',
  'psql -c "SELECT 1"', "grep 'DROP TABLE' file", 'git restore --staged a', 'kubectl delete pod p --dry-run=client'])(
  'a service command that deletes nothing never reaches the card: %s', async command => {
    const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>(async () => ({ approved: false }));
    const { hook, answer } = await openTurn(undefined, [], { requestApproval });
    await hook('Bash', { command }, { requestId: 'service' });
    expect(answer('service')).toEqual({});
    expect(requestApproval).not.toHaveBeenCalled();
  });
