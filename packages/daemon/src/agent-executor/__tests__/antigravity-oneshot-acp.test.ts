import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { createAgentExecutor } from '../index.js';
import type { ArgvPromptVariants } from '../contracts.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import type { AgentRuntimePort } from '../../ports/agent-runtime.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';

type Message = { id?: number; method?: string; params?: unknown; result?: { outcome?: { optionId?: string } } };

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill() { setImmediate(() => this.emit('close', null, 'SIGTERM')); return true; }
}

/** A scripted `agy acp`: answers the handshake, then runs `onPrompt` for the turn. */
function scriptedAgy({ child, received, onPrompt }: {
  child: FakeChild; received: Message[];
  onPrompt: (required: { promptId: number; emit: (message: Record<string, unknown>) => void }) => void;
}) {
  // Deferred, as a real child's replies are: never inside the write that asked for them.
  const emit = (message: Record<string, unknown>) => {
    setImmediate(() => child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`));
  };
  let promptId = 0;
  child.stdin.on('data', (chunk: Buffer) => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const message = JSON.parse(line) as Message;
      received.push(message);
      if (message.method === 'session/prompt') { promptId = message.id!; onPrompt({ promptId, emit }); }
      else if (message.method === 'session/new') emit({ id: message.id, result: { sessionId: 's1' } });
      else if (message.method) emit({ id: message.id, result: {} });
      else if (message.id === 90) emit({ id: promptId, result: { stopReason: 'end_turn' } });
    }
  });
  child.stdin.on('finish', () => child.emit('close', 0, null));
}

const shellTurn = ({ emit }: { emit: (message: Record<string, unknown>) => void }) => {
  const update = (body: Record<string, unknown>) => emit({ method: 'session/update', params: { sessionId: 's1', update: body } });
  update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', status: 'completed',
    rawInput: { command: 'echo receipt' }, rawOutput: 'receipt' });
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
  emit({ id: 90, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't2', kind: 'execute' },
    options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } });
};

const capabilities = { shell: true, fileWrite: true, userMcp: true, subagents: true,
  userSettings: true, web: true, workflows: true, loginEnvironment: true };
const parity = { nativeToolAccess: true, cliParity: true, permissionMode: 'bypass', nativeCapabilities: capabilities } as const;

async function start({ onPrompt, policy = parity, refuseWith, argvPromptVariants }: {
  onPrompt: Parameters<typeof scriptedAgy>[0]['onPrompt'];
  policy?: { permissionMode: 'bypass' | 'restricted'; cliParity?: boolean; nativeToolAccess?: boolean; nativeCapabilities: typeof capabilities };
  refuseWith?: string;
  argvPromptVariants?: ArgvPromptVariants;
}) {
  const child = new FakeChild();
  const received: Message[] = [];
  const spawned: (readonly string[])[] = [];
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const def: RuntimeAgentDef = { ...getAgentDef({ id: 'antigravity' })!, ...fixtureModelDiscovery };
  const port = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => ({ selectedPath: '/fake/agy', pathResolvedPath: '/fake/agy',
    configuredOverridePath: null, launchPath: '/fake/agy', launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
    applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {} }, { env: {} });
  const refusing: AgentRuntimePort = { ...port, strategies: { ...port.strategies, for: required => ({ ...port.strategies.for(required),
    headlessOneShot: { launchRefusal: async () => refuseWith ?? null } }) } };
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: ((_command: string, args: readonly string[]) => {
    spawned.push(args);
    scriptedAgy({ child, received, onPrompt });
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  }) as typeof nodeSpawn }), agentRuntime: refuseWith === undefined ? port : refusing }, {});
  const { run } = await lifecycle.start({ contextRef: 'agy-one-shot' });
  // `reasoning` is what a saved chat setting still sends; agy takes its effort from the model id.
  const refused: unknown = await executor.run({ runId: run.id, agentId: 'antigravity', prompt: 'question', cwd: '/missing-fixture-workspace' },
    { ...policy, reasoning: 'medium', ...(argvPromptVariants ? { argvPromptVariants } : {}) }).then(() => undefined, (error: unknown) => error);
  const events: unknown[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => events.push(event) });
  const finished = () => lifecycle.waitForTerminal({ runId: run.id });
  return { child, received, spawned, events, finished, refused };
}

const agentEvent = (payload: Record<string, unknown>) => expect.objectContaining({ kind: 'agent', payload: expect.objectContaining(payload) });

it('runs a one-shot agy turn over ACP with its native tool receipts', async () => {
  const run = await start({ onPrompt: shellTurn });
  // Succeeding also shows the saved 'medium' effort was not asked of agy, which offers none here.
  expect((await run.finished()).state).toBe('succeeded');
  expect(run.refused).toBeUndefined();
  expect(JSON.stringify(run.received)).not.toContain('medium');
  expect(run.spawned[0]![0]).toBe('acp');
  expect(run.events).toContainEqual(agentEvent({ type: 'tool_use', name: 'Bash', input: { command: 'echo receipt' } }));
  expect(run.events).toContainEqual(agentEvent({ type: 'tool_result', toolUseId: 't1', content: 'receipt', isError: false }));
  // Refused even with the grant: what it covers runs under the skip flag without asking.
  expect(run.received).toContainEqual(expect.objectContaining({ id: 90, result: { outcome: { outcome: 'selected', optionId: 'deny' } } }));
});

it('refuses a tool for a one-shot run without Full CLI access, and shows it in the chat', async () => {
  const run = await start({ onPrompt: shellTurn, policy: { permissionMode: 'bypass', nativeCapabilities: capabilities } });
  await run.finished();
  expect(run.received).toContainEqual(expect.objectContaining({ id: 90, result: { outcome: { outcome: 'selected', optionId: 'deny' } } }));
  expect(run.events).toContainEqual(agentEvent({ type: 'tool_result', toolUseId: 't2', isError: true }));
});

it('refuses an agy that is too old before starting it, with the reason in the chat', async () => {
  const run = await start({ onPrompt: shellTurn, refuseWith: 'Antigravity 1.5.0 is too old for this app.' });
  expect(run.refused).toMatchObject({ code: 'AGENT_RUNTIME_UNSUPPORTED' });
  expect((await run.finished()).state).toBe('failed');
  expect(run.spawned).toEqual([]);
  expect(JSON.stringify(run.events)).toContain('Antigravity 1.5.0 is too old for this app.');
});

it('redacts a sign-in link reported over ACP before any lifecycle event', async () => {
  const run = await start({ onPrompt: ({ promptId, emit }) => {
    emit({ id: promptId, error: { code: -32000,
      message: 'Sign in at https://accounts.google.com/o/oauth2/auth?client_id=secret&redirect_uri=private' } });
  } });
  expect((await run.finished()).state).toBe('failed');
  await vi.waitFor(() => expect(JSON.stringify(run.events)).toContain('[redacted sign-in URL]'));
  expect(JSON.stringify(run.events)).not.toContain('client_id');
  expect(JSON.stringify(run.events)).not.toContain('redirect_uri=private');
});

const variants = [{ id: 'base', prompt: 'question' }, { id: 'catalog', prompt: 'question with a catalog' },
  { id: 'full', prompt: `question with full guidance ${'x'.repeat(40_000)}` }] as const;

it('sends the richest prompt variant on a one-shot turn, whatever its size, and reports it', async () => {
  const onSelected = vi.fn(async () => {});
  const run = await start({ onPrompt: shellTurn, argvPromptVariants: { candidates: variants, onSelected } });
  expect((await run.finished()).state).toBe('succeeded');
  expect(onSelected.mock.calls).toEqual([[{ runId: expect.any(String), id: 'full' }]]);
  const prompt = run.received.find(message => message.method === 'session/prompt');
  expect(JSON.stringify(prompt?.params)).toContain(variants[2].prompt);
});

it('does not start a run whose prompt choice the host declines', async () => {
  const run = await start({ onPrompt: shellTurn,
    argvPromptVariants: { candidates: variants, onSelected: async () => { throw new Error('private host detail'); } } });
  expect(run.refused).toMatchObject({ code: 'AGENT_SPAWN_FAILED', message: expect.stringContaining('declined the selected prompt') });
  expect(run.spawned).toEqual([]);
  expect((await run.finished()).state).toBe('failed');
  expect(JSON.stringify(run.events)).not.toContain('private host detail');
});
