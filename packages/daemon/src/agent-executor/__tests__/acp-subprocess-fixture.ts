import type { AgentLaunchResolution, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunAgentPayload, RunProtocolEvent } from '@jini-ai/protocol';
import type { RunLifecycle } from '../../run-lifecycle.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';

/**
 * A real Node subprocess speaking the smallest useful ACP conversation. It
 * sends a permission request after the prompt; only the host-selected `allow`
 * option makes it emit text and complete. Keeping it in-process as a script
 * makes this a portable integration fixture rather than a dependency on any
 * vendor CLI or credentials.
 */
const ACP_FIXTURE = String.raw`
let buffered = '';
let receivedMcpServers = null;
let promptRequestId = null;
let promptText;
const supportsLoad = process.argv.includes('load-session');
let sessionId = 'fixture-session';
function send(frame) { process.stdout.write(JSON.stringify(frame) + '\n'); }
function handle(frame) {
  if (frame.method === 'initialize') {
    send({ jsonrpc: '2.0', id: frame.id, result: supportsLoad ? { agentCapabilities: { loadSession: true } } : {} });
    return;
  }
  if (frame.method === 'session/new') {
    receivedMcpServers = frame.params && frame.params.mcpServers;
    send({ jsonrpc: '2.0', id: frame.id, result: { sessionId } });
    return;
  }
  if (frame.method === 'session/load' && supportsLoad) {
    sessionId = frame.params.sessionId;
    send({ jsonrpc: '2.0', id: frame.id, result: {} });
    return;
  }
  if (frame.method === 'session/prompt') {
    promptRequestId = frame.id;
    promptText = frame.params.prompt[0].text;
    send({
      jsonrpc: '2.0',
      id: 91,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { toolCallId: 'fixture-call', title: 'write fixture output' },
        options: [
          { optionId: 'reject', kind: 'reject_once' },
          { optionId: 'allow', kind: 'allow_once' }
        ]
      }
    });
    return;
  }
  if (frame.id === 91 && frame.result && frame.result.outcome && frame.result.outcome.optionId === 'allow') {
    if (process.argv[1] === 'fail-after-write') {
      require('node:fs').writeFileSync('fixture-output.txt', 'write succeeded');
      send({ jsonrpc: '2.0', method: 'session/update',
        params: { update: { sessionUpdate: 'tool_call', toolCallId: 'fixture-call', kind: 'edit', title: 'write fixture-output.txt', status: 'in_progress' } } });
      const final = { jsonrpc: '2.0', method: 'session/update',
        params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'fixture-call', status: 'completed' } } };
      process.stdout.write(JSON.stringify(final), () => process.exit(23));
      return;
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', text: process.argv[1] === 'echo-prompt' ? promptText : 'ACP fixture completed.' } }
    });
    // Echo back what session/new actually delivered, so a test can assert MCP-server delivery from
    // the real subprocess's own point of view rather than from a stubbed transport. Emitted only
    // when servers were delivered, so a run with no MCP injection stays byte-identical.
    if (Array.isArray(receivedMcpServers) && receivedMcpServers.length > 0) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', text: ' MCP:' + JSON.stringify(receivedMcpServers) } }
      });
    }
    send({ jsonrpc: '2.0', id: promptRequestId, result: {} });
  }
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  for (;;) {
    const newline = buffered.indexOf('\n');
    if (newline < 0) return;
    const line = buffered.slice(0, newline);
    buffered = buffered.slice(newline + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on('end', () => process.exit(0));
`;

export function fixtureDef(overrides: Partial<RuntimeAgentDef> = {}, { echoPrompt = false, supportsLoad = false, failAfterWrite = false } = {}): RuntimeAgentDef {
  return {
    ...fixtureModelDiscovery,
    id: 'acp-fixture',
    name: 'ACP Fixture',
    bin: process.execPath,
    versionArgs: ['--version'],
    fallbackModels: [],
    buildArgs: () => ['-e', ACP_FIXTURE, ...(echoPrompt ? ['echo-prompt'] : []), ...(supportsLoad ? ['load-session'] : []), ...(failAfterWrite ? ['fail-after-write'] : [])],
    streamFormat: 'acp-json-rpc',
    ...overrides,
  };
}

/** Shared launch resolution for the fixture — every field is the host Node binary, no PATH lookup. */
export function fixtureLaunch(): AgentLaunchResolution {
  return {
    selectedPath: process.execPath,
    pathResolvedPath: process.execPath,
    configuredOverridePath: null,
    launchPath: process.execPath,
    launchKind: 'selected',
    childPathPrepend: [],
    diagnostic: null,
  } as AgentLaunchResolution;
}

/** Concatenated `text_delta` deltas for a finished run — what the fixture actually said. */
export async function streamedText(lifecycle: Pick<RunLifecycle, 'stream'>, runId: string): Promise<string> {
  const events: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId: runId, onEvent: (event) => events.push(event) });
  return events
    .filter((event) => event.kind === 'agent')
    .map((event) => event.payload as RunAgentPayload)
    .filter((payload): payload is Extract<RunAgentPayload, { type: 'text_delta' }> => payload.type === 'text_delta')
    .map((payload) => payload.delta)
    .join('');
}

