import { describe, expect, it } from 'vitest';
import { createJsonEventStreamHandler } from '../json-event-stream.js';
import { antigravityAgentDef, redactAntigravityAuthUrls } from '../defs/antigravity/index.js';

/** Published agy step_update/tool_info wire shape, not Gemini CLI's legacy stream. */
function toolFrame(name: string, parameters: Record<string, unknown>, index = 4, state = 'DONE') {
  return { event: 'step_update', step_update: { conversation_id: 'conversation', step_index: index,
    state, step_type: 'tool', tool_name: name, tool_info: { name, parameters, output: 'finished' } } };
}

function replayAntigravity(frames: readonly unknown[]): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
  parser.feed({ chunk: frames.map(frame => JSON.stringify(frame)).join('\n') });
  parser.flush();
  return events;
}

// agy 1.5.25 sent a terminal ERROR step with tool_info.error in the marketing host replay.
const failedExec = { event: 'step_update', step_update: { conversation_id: 'conversation', step_index: 4,
  state: 'ERROR', step_type: 'tool', tool_name: 'run_command', duration_seconds: 0.01,
  tool_info: { name: 'run_command', error: { type: 'permission_denied',
    message: 'Cannot execute /private/setup after sign-in at https://accounts.google.com/o/oauth2/auth?client_id=private' } } } };

describe('Antigravity native audit', () => {
  it('redacts sign-in URLs without breaking the structured frame', () => {
    const frame = { event: 'result', result: { status: 'ERROR', error:
      'Sign in at https://accounts.google.com/o/oauth2/auth?client_id=private&redirect_uri=private' } };
    const safe = redactAntigravityAuthUrls({ fullText: JSON.stringify(frame) });
    expect(JSON.parse(safe).result.error).toBe('Sign in at [redacted sign-in URL]');
    expect(safe).not.toContain('private');
  });

  it('requests the structured stream that supplies real native tool receipts', () => {
    const args = antigravityAgentDef.buildArgs({ prompt: 'question', imagePaths: [] });
    expect(args.slice(0, 2)).toEqual(['--output-format', 'stream-json']);
    expect(antigravityAgentDef.streamFormat).toBe('json-event-stream');
    expect(antigravityAgentDef).toMatchObject({ eventParser: 'antigravity' });
    expect(args.slice(-2)).toEqual(['-p', 'question']);
  });

  it('audits a shell invocation once across ACTIVE, DONE and replayed DONE frames', () => {
    const events: Record<string, unknown>[] = [];
    const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
    const frames = [toolFrame('run_command', { CommandLine: 'echo hello' }, 4, 'ACTIVE'),
      toolFrame('run_command', { CommandLine: 'echo hello' }), toolFrame('run_command', { CommandLine: 'echo hello' })];
    const wire = frames.map(frame => JSON.stringify(frame)).join('\n');
    parser.feed({ chunk: wire.slice(0, 37) });
    parser.feed({ chunk: wire.slice(37) });
    parser.flush();
    expect(events).toEqual([
      { type: 'tool_use', id: 'conversation:4', name: 'Bash', input: { command: 'echo hello' } },
      { type: 'tool_result', toolUseId: 'conversation:4', content: 'finished', isError: false },
    ]);
  });

  it.each([true, false])('emits one correlated ERROR receipt with prior ACTIVE = %s', withActive => {
    const active = toolFrame('run_command', { CommandLine: 'echo hello' }, 4, 'ACTIVE');
    const events = replayAntigravity([...(withActive ? [active] : []), failedExec, failedExec]);
    expect(events).toEqual([
      { type: 'tool_use', id: 'conversation:4', name: 'Bash', input: withActive ? { command: 'echo hello' } : {} },
      { type: 'tool_result', toolUseId: 'conversation:4', content: 'Antigravity denied permission for this tool.', isError: true },
    ]);
  });

  it('audits an ERROR edit without retaining the document or native error text', () => {
    const edit = toolFrame('replace_file_content', { TargetFile: '/site/page.html', CodeContent: 'private document' }, 4, 'ERROR');
    const events = replayAntigravity([{ ...edit, step_update: { ...edit.step_update,
      tool_info: { ...edit.step_update.tool_info, error: failedExec.step_update.tool_info.error } } }]);
    expect(events).toEqual([
      { type: 'tool_use', id: 'conversation:4', name: 'Edit', input: { file_path: '/site/page.html' } },
      { type: 'tool_result', toolUseId: 'conversation:4', content: 'Antigravity denied permission for this tool.', isError: true },
    ]);
  });

  it.each(['write_to_file', 'replace_file_content', 'multi_replace_file_content'])(
    'audits %s paths without retaining document contents', name => {
      const events: Record<string, unknown>[] = [];
      const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
      parser.feed({ chunk: JSON.stringify(toolFrame(name, { TargetFile: '/site/page.html', CodeContent: 'private document' })) });
      parser.flush();
      expect(events[0]).toEqual({ type: 'tool_use', id: 'conversation:4',
        name: name === 'write_to_file' ? 'Write' : 'Edit', input: { file_path: '/site/page.html' } });
      expect(JSON.stringify(events)).not.toContain('private document');
    });

  it('drops tool frames without a conversation, a numeric step index or a tool name, and passes unknown events through raw', () => {
    const events: Record<string, unknown>[] = [];
    const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
    const done = toolFrame('run_command', { CommandLine: 'echo hidden' });
    const unknown = JSON.stringify({ event: 'heartbeat', at: 3 });
    const frames = [
      { ...done, step_update: { ...done.step_update, conversation_id: 7 } },
      { ...done, step_update: { ...done.step_update, step_index: '4' } },
      { ...done, step_update: { ...done.step_update, tool_name: undefined, tool_info: { parameters: { CommandLine: 'echo hidden' } } } },
    ];
    parser.feed({ chunk: `${frames.map(frame => JSON.stringify(frame)).join('\n')}\n${unknown}\n` });
    parser.flush();
    expect(events).toEqual([{ type: 'raw', line: unknown }]);
  });

  it('waits for real parameters when ACTIVE only announces a tool name', () => {
    const events: Record<string, unknown>[] = [];
    const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
    parser.feed({ chunk: JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conversation',
      step_index: 4, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' } }) + '\n' });
    expect(events).toEqual([]);
    parser.feed({ chunk: JSON.stringify(toolFrame('run_command', { CommandLine: 'echo actual' })) + '\n' });
    expect(events[0]).toEqual({ type: 'tool_use', id: 'conversation:4', name: 'Bash', input: { command: 'echo actual' } });
  });

  it('preserves native tool failures and a terminal-only response', () => {
    const events: Record<string, unknown>[] = [];
    const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
    const failed = toolFrame('run_command', { CommandLine: 'denied' });
    parser.feed({ chunk: JSON.stringify({ ...failed, step_update: { ...failed.step_update,
      tool_info: { ...failed.step_update.tool_info, error: { type: 'permission_denied', message: 'denied by policy' } } } }) + '\n' });
    parser.feed({ chunk: JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done' } }) + '\n' });
    expect(events).toContainEqual({ type: 'tool_result', toolUseId: 'conversation:4', content: 'denied by policy', isError: true });
    expect(events).toContainEqual({ type: 'text_delta', delta: 'Done' });
  });

  it('streams response deltas without repeating the terminal response, and preserves failure', () => {
    const events: Record<string, unknown>[] = [];
    const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
    for (const frame of [
      { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Hello' } },
      { event: 'result', result: { status: 'ERROR', response: 'Hello', error: 'quota exhausted' } },
    ]) parser.feed({ chunk: JSON.stringify(frame) + '\n' });
    expect(events.filter(event => event.type === 'text_delta')).toEqual([{ type: 'text_delta', delta: 'Hello' }]);
    expect(events).toContainEqual({ type: 'error', message: 'quota exhausted' });
  });
});

describe('Antigravity print-mode no reply', () => {
  const denied = { event: 'result', result: { status: 'SUCCESS', response: '', usage: { output_tokens: 0 },
    denied_actions: [{ tool_name: 'run_command', parameters: { CommandLine: '/private/setup', token: 'bridge-secret' } }] } };

  it('reports one redacted permission diagnostic after a denied empty SUCCESS', () => {
    const events = replayAntigravity([failedExec, denied, denied]);
    expect(events.filter(event => event.type === 'error')).toEqual([{ type: 'error', code: 'NO_REPLY',
      reason: 'permission_denied', message: 'Antigravity returned no reply after denying a tool action.' }]);
    expect(events).toContainEqual({ type: 'usage', inputSumsModelCalls: true, usage: { input_tokens: undefined, output_tokens: 0,
      thought_tokens: undefined, cached_read_tokens: undefined } });
    expect(events.some(event => event.type === 'text_delta')).toBe(false);
  });

  it('recognizes denied_actions even without tool steps', () => {
    expect(replayAntigravity([denied]).filter(event => event.type === 'error')).toEqual([{ type: 'error',
      code: 'NO_REPLY', reason: 'permission_denied', message: 'Antigravity returned no reply after denying a tool action.' }]);
  });

  it.each([
    ['MCP_BRIDGE_UNAVAILABLE', '', 'mcp_bridge_unavailable', 'Antigravity returned no reply because the MCP bridge was unavailable.'],
    ['deadline_exceeded', '', 'timeout', 'Antigravity returned no reply after a tool timed out.'],
    ['unknown_failure', 'MCP tool call to server "private-server" timed out after 3m0s', 'timeout',
      'Antigravity returned no reply after a tool timed out.'],
    ['unrecognized', 'input says timeout and permission_denied but is not a native error code', 'unknown',
      'Antigravity returned no reply after a tool failed without a recognized error code.'],
  ])('classifies only recognized error evidence (%s)', (type, nativeMessage, reason, message) => {
    const step = failedExec.step_update;
    const failure = { ...failedExec, step_update: { ...step, tool_info: { ...step.tool_info,
      error: { type, message: nativeMessage } } } };
    const success = { event: 'result', result: { status: 'SUCCESS', response: '' } };
    expect(replayAntigravity([failure, success]).filter(event => event.type === 'error'))
      .toEqual([{ type: 'error', code: 'NO_REPLY', reason, message }]);
  });

  it('does not diagnose a no-reply when the stream or terminal result supplied an answer', () => {
    const delta = { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Done' } };
    const answered = { ...denied, result: { ...denied.result, response: 'Done' } };
    for (const frames of [[failedExec, delta, denied], [failedExec, answered]]) {
      const events = replayAntigravity(frames);
      expect(events.filter(event => event.type === 'error')).toEqual([]);
      expect(events.filter(event => event.type === 'text_delta')).toEqual([{ type: 'text_delta', delta: 'Done' }]);
    }
  });

  it('leaves a successful tool-only turn alone when no action failed or was denied', () => {
    const done = toolFrame('list_directory', { DirectoryPath: '/site' });
    const result = { event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [] } };
    expect(replayAntigravity([done, result]).filter(event => event.type === 'error')).toEqual([]);
  });
});

it('reports the initialized model and maps all four terminal token counters', () => {
  const events: Record<string, unknown>[] = [];
  const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
  for (const frame of [
    { event: 'init', init: { model: 'gemini-fixture' } },
    { event: 'result', result: { status: 'SUCCESS', response: 'Answer', usage: {
      input_tokens: 29, output_tokens: 13, thinking_tokens: 8, cache_read_tokens: 4,
    } } },
  ]) parser.feed({ chunk: JSON.stringify(frame) + '\n' });
  expect(events).toEqual([
    { type: 'status', label: 'initializing', model: 'gemini-fixture' },
    { type: 'text_delta', delta: 'Answer' },
    { type: 'usage', inputSumsModelCalls: true, usage: { input_tokens: 29, output_tokens: 13, thought_tokens: 8, cached_read_tokens: 4 } },
  ]);
});

it('preserves an unaliased tool receipt and reports a failure without a diagnostic', () => {
  const events: Record<string, unknown>[] = [];
  const parser = createJsonEventStreamHandler({ kind: 'antigravity', onEvent: event => events.push(event) });
  for (const frame of [
    { event: 'step_update', step_update: { conversation_id: 'conversation', step_index: 6,
      state: 'DONE', step_type: 'tool', tool_name: 'list_directory',
      tool_info: { parameters: { DirectoryPath: '/site' }, output: ['page.html'], error: null } } },
    { event: 'result', result: { status: 'ERROR', response: '' } },
  ]) parser.feed({ chunk: JSON.stringify(frame) + '\n' });
  expect(events).toEqual([
    { type: 'tool_use', id: 'conversation:6', name: 'list_directory', input: { DirectoryPath: '/site' } },
    { type: 'tool_result', toolUseId: 'conversation:6', content: '', isError: false },
    { type: 'error', message: 'Antigravity did not complete the turn.' },
  ]);
});
