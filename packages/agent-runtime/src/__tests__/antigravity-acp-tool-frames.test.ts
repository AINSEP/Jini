/**
 * Frames captured from `agy acp` 1.6.4, with ids and paths replaced. The failed MCP frame is of a tool
 * that returned an error; none was captured for a call that never reached the server.
 */
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { attachAcpSession } from '../agent-protocol/acp/session.js';
import { antigravityAgentDef } from '../defs/antigravity/index.js';

class FakeStdin extends EventEmitter {
  write(_chunk: string) { return true; }
  end() {}
}
class FakeChild extends EventEmitter {
  stdin = new FakeStdin();
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  kill() { return true; }
}

type Frame = Record<string, unknown>;

/** A session reading agy's frames for a run whose host server is `hostMcpServerName`. */
function session(hostMcpServerName: string | undefined, { refusePermissions = false } = {}) {
  const child = new FakeChild();
  const send = vi.fn();
  attachAcpSession({ child: child as never, prompt: 'hi', send }, {
    refusePermissions,
    readToolFrame: frame => antigravityAgentDef.readAcpToolFrame({ frame, hostMcpServerName }),
  });
  const emit = (message: Frame) => child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  emit({ id: 1, result: {} });
  emit({ id: 2, result: { sessionId: 's1' } });
  const update = (frame: Frame) => emit({ method: 'session/update', params: { sessionId: 's1', update: frame } });
  const tools = () => send.mock.calls.map(call => call[0].payload as Frame).filter(payload => String(payload.type).startsWith('tool_'));
  return { emit, update, tools };
}

const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];

/** The two frames agy sends for one call. */
function call({ id, name, args, kind, title, output, status = 'completed', rawOutput = output, extra }: {
  id: string; name: string; args: Frame; kind: string; title: string; output: string; status?: string; rawOutput?: unknown; extra?: Frame;
}): Frame[] {
  const shared = { toolCallId: id, name, args, kind, title, rawInput: args, ...extra };
  return [
    { sessionUpdate: 'tool_call', ...shared, status: 'in_progress' },
    { sessionUpdate: 'tool_call_update', ...shared, status, rawOutput, content: text(output) },
  ];
}

const shellArgs = { CommandLine: 'echo agy-probe', WaitMsBeforeAsync: 5000, toolSummary: 'Echo agy-probe' };
const shellOutput = 'Command exited with code 0.\n\nCommand output:\nagy-probe\r\n';
const shell = call({ id: 'call_shell', name: 'run_command', args: shellArgs, kind: 'execute', title: 'echo agy-probe',
  output: shellOutput, rawOutput: { output: shellOutput, exit_code: 0 } });

const mcpCall = (tool: string, output: string, status?: string) => call({ id: `call_${tool}`, name: 'call_mcp_tool',
  kind: 'execute', title: `MCP Tool ${tool}`, args: { Arguments: {}, ServerName: 'jini', ToolName: tool }, output,
  ...(status ? { status } : {}) });
const mcp = mcpCall('probe_ping', 'pong');
const failedMcp = mcpCall('probe_fail', 'probe_fail: made-up failure', 'failed');

const schemaRead = (path: string) => call({ id: 'call_read', name: 'read_file', args: { Path: path }, kind: 'read',
  title: `File ${path}`, output: 'Showing lines 1-1 of 1\n{"name":"probe_ping"}', extra: { locations: [{ path }] } });
const schemaPath = (server: string) => join(homedir(), '.gemini', 'antigravity-cli', 'mcp', server, 'probe_ping.json');

it('records a shell command as print mode did, by its command line alone', () => {
  const run = session('jini');
  shell.forEach(run.update);
  expect(run.tools()).toMatchObject([
    { type: 'tool_use', id: 'call_shell', name: 'Bash', input: { command: 'echo agy-probe' } },
    { type: 'tool_result', toolUseId: 'call_shell', isError: false },
  ]);
  expect(run.tools()[0]?.input).toEqual({ command: 'echo agy-probe' });
});

it('adds nothing for a call to the host server or the read of its schema', () => {
  const run = session('jini');
  [...schemaRead(schemaPath('jini')), ...mcp].forEach(run.update);
  expect(run.tools()).toEqual([]);
});

it.each([['another server name', 'acme-tools'], ['no host server', undefined]])(
  'shows the call and the read, with %s, under their own names', (_case, host) => {
    const run = session(host);
    [...schemaRead(schemaPath('jini')), ...mcp].forEach(run.update);
    expect(run.tools()).toMatchObject([
      { type: 'tool_use', id: 'call_read', name: 'Read', input: { file_path: schemaPath('jini') } },
      { type: 'tool_result', toolUseId: 'call_read', isError: false },
      { type: 'tool_use', id: 'call_probe_ping', name: 'mcp__jini__probe_ping', input: {} },
      { type: 'tool_result', toolUseId: 'call_probe_ping', content: 'pong', isError: false },
    ]);
    expect(run.tools()[2]).not.toHaveProperty('bridgeCall');
  });

it.each([
  join(homedir(), 'notes', 'probe_ping.json'),
  join(homedir(), '.gemini', 'antigravity-cli', 'mcp', 'jini', '..', '..', 'settings.json'),
  '/elsewhere/.gemini/antigravity-cli/mcp/jini/probe_ping.json',
])('shows a read outside the schema folder of the host server: %s', path => {
  const run = session('jini');
  schemaRead(path).forEach(run.update);
  expect(run.tools()).toMatchObject([{ type: 'tool_use', name: 'Read' }, { type: 'tool_result' }]);
});

it('shows a failed call to the host server with its error, marked to fold into the row the host saved', () => {
  const run = session('jini');
  failedMcp.forEach(run.update);
  expect(run.tools()).toMatchObject([
    { type: 'tool_use', name: 'mcp__jini__probe_fail', input: {}, bridgeCall: { name: 'probe_fail', input: {}, buffered: true } },
    { type: 'tool_result', content: 'probe_fail: made-up failure', isError: true },
  ]);
});

it.each([['the shell command', shell, 'Bash'], ['the host call', mcp, 'mcp__jini__probe_ping']])(
  'shows a refused request for %s', (_case, frames, name) => {
    const run = session('jini', { refusePermissions: true });
    run.update(frames[0]!);
    run.emit({ id: 'jetski-acp-front:2', method: 'session/request_permission', params: { sessionId: 's1',
      toolCall: { ...frames[0], status: 'pending' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } });
    expect(run.tools()).toMatchObject([
      { type: 'tool_use', name }, { type: 'tool_result', isError: true },
    ]);
    expect(run.tools()).toHaveLength(2);
    // It never ran, so the host has no row of it to fold into.
    expect(run.tools()[0]).not.toHaveProperty('bridgeCall');
  });
