import type { ServerRoute } from '@jini-ai/core/contracts/server';
import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { vi, type Mock } from 'vitest';
import type { AgentExecutor, McpJsonInjectionOptions, createAgentExecutor } from '../../agent-executor/index.js';
import { agentRuntimeFixture, runtimeFixture } from '../../agent-executor/__tests__/runtime-fixture.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import type { RunLifecycle } from '../../run-lifecycle.js';
import type { AssistantBridgeAppPort, AssistantHostRequired, RunOptions, ScopeLookup } from '../ports.js';
import { createAssistantHost } from '../index.js';

export const PRIVATE = 'fixture-private-diagnostic';
export const URL = 'http://127.0.0.1:4321';
export type Scope = { name: string };
export type Required = AssistantHostRequired<Scope, string, never>;
type RunInput = Parameters<AgentExecutor['run']>[0];
type Listen = Awaited<ReturnType<AssistantBridgeAppPort['prepare']>>['listen'];

export interface FakeApp {
  app: { prepare: Mock<AssistantBridgeAppPort['prepare']> };
  prepare: Mock<AssistantBridgeAppPort['prepare']>;
  listen: Mock<Listen>;
  close: Mock<Awaited<ReturnType<Listen>>['close']>;
  routes: ServerRoute[];
}

export type HostFixture = {
  required: Required;
  app: FakeApp;
  diagnostics: ReturnType<typeof createRecordingReporter>;
} & ReturnType<typeof fixtureStore> & ReturnType<typeof fixtureTools> & ReturnType<typeof fixturePorts>;

export function gate(): { promise: Promise<void>; release: () => void } {
  let release: () => void = () => { throw new Error('uninitialized barrier'); };
  const promise = new Promise<void>(resolve => { release = () => resolve(); });
  return { promise, release };
}

export function fakeApp(): FakeApp {
  const routes: ServerRoute[] = [];
  const close = vi.fn<Awaited<ReturnType<Listen>>['close']>(async () => {});
  const listen = vi.fn<Listen>(async () => ({ url: URL, close }));
  const prepare = vi.fn<AssistantBridgeAppPort['prepare']>(() => ({
    routeHost: fakeDaemonRouteHost(),
    mount: ({ routes: mounted }) => { routes.push(...mounted); },
    listen,
  }));
  return { app: { prepare }, prepare, listen, close, routes };
}

function fixtureStore() {
  const gaps: ToolGapEntry[] = [];
  const appendToolGap = vi.fn<Required['conversations']['appendToolGap']>(({ entry }) => { gaps.push(entry); });
  const listToolGaps = vi.fn<Required['conversations']['listToolGaps']>(() => gaps.slice());
  const unused = (): never => { throw new Error('a host must not call transcript operations'); };
  const conversations: Required['conversations'] = {
    list: unused, create: unused, rename: unused, remove: unused, loadMessages: unused, saveMessage: unused,
    appendToolGap, listToolGaps,
  };
  return { gaps, conversations, appendToolGap, listToolGaps };
}

function fixtureTools() {
  const handler = vi.fn(async ({ scope, principal }: { scope: Scope | null; principal: string }) => ({ scope, principal }));
  const tools: Required['tools'] = {
    build: ({ scopeOf }: { scopeOf: ScopeLookup<Scope> }) => [{
      descriptor: { id: 'scope_probe', description: 'Report scope', inputSchema: { type: 'object' }, readOnly: true },
      policy: { authorize: () => 'allow' },
      handler: ({ run, principal }) => handler({ scope: scopeOf({ runId: run.id }), principal: principal.id }),
    }],
    catalog: ({ registry }) => ({
      search: () => registry.list({}).map(({ id, description }) => ({ id, description: description ?? '', source: 'fixture-source', score: 0 })),
      describe: ({ id }) => {
        const tool = registry.list({}).find(entry => entry.id === id);
        return tool ? { id, description: tool.description ?? '', inputSchema: tool.inputSchema, source: 'fixture-source' } : null;
      },
    }),
    executorOptions: {},
    auditListDescription: 'List the owner audit',
  };
  return { tools, handler };
}

function fixturePorts() {
  const eventLog = createInMemoryEventLog({});
  const ensureDirectory = vi.fn<Required['run']['ensureDirectory']>();
  const prepareMcp = vi.fn<Required['mcp']['prepare']>();
  const readSignals = vi.fn<Required['turn']['readSignals']>(({ agentId }) => `signals:${agentId}`);
  const plan = vi.fn<Required['turn']['plan']>(({ input, scope, signals, workDir }) => ({
    cwd: workDir,
    prompt: `${scope?.name ?? 'general'}: ${input.prompt}`,
    auditLocation: scope?.name ?? 'general',
    runOptions: { systemPromptOverlay: signals, permissionMode: 'restricted' },
    allowPersonalMcpSetup: input.agentId === 'agent-b',
  }));
  const controller = new AbortController();
  const dispose: Mock<() => void> = vi.fn();
  const deadline = vi.fn<Required['shutdown']['deadline']>(() => ({ signal: controller.signal, dispose }));
  return { eventLog, ensureDirectory, prepareMcp, readSignals, plan, controller, dispose, deadline };
}

export function fixture(): HostFixture {
  const app = fakeApp();
  const store = fixtureStore();
  const tools = fixtureTools();
  const ports = fixturePorts();
  let nextToken = 0;
  const diagnostics = createRecordingReporter({ iso: '2026-01-01T00:00:00Z', ids: [
    'ERR-AAAA-BBBB-CCCC-0001', 'ERR-AAAA-BBBB-CCCC-0002', 'ERR-AAAA-BBBB-CCCC-0003',
  ] }, { redaction: { exactSecrets: [PRIVATE] } });
  const required: Required = {
    app: app.app,
    identity: { principal: { id: 'owner' }, contextRef: 'host-conversation', auditWorkspaceId: 'audit-workspace' },
    run: { workDir: '/work', ensureDirectory: ports.ensureDirectory, eventLog: ports.eventLog,
      lifecycleOptions: { slowRunThresholdMs: null }, hostEnv: {}, runtime: runtimeFixture(),
      agentRuntime: agentRuntimeFixture({ getAgentDef: () => null }, { env: {} }), executorOptions: {} },
    tools: tools.tools,
    conversations: store.conversations,
    credentials: { mintToken: () => `token-${++nextToken}`, digest: ({ token }) => `digest:${token}` },
    mcp: { launch: { command: 'bridge', args: ['serve'], env: { APP_MODE: 'bridge' } }, prepare: ports.prepareMcp },
    turn: { snapshotScope: ({ scope }) => scope === null ? null : { ...scope }, readSignals: ports.readSignals, plan: ports.plan },
    diagnostics: { versions: { app: 'fixture', jini: 'fixture' }, createReporter: () => diagnostics.reporter,
      redact: ({ text }) => text.replaceAll(PRIVATE, '[masked]'), startFailureMessage: 'The assistant could not start this turn.' },
    shutdown: { deadline: ports.deadline },
  };
  return { required, app, ...store, ...tools, ...ports, diagnostics };
}

export function stubExecutor(
  run: (required: RunInput, options: RunOptions, lifecycle: RunLifecycle) => Promise<void> = async () => {},
): Mock<typeof createAgentExecutor> {
  return vi.fn<typeof createAgentExecutor>(({ lifecycle }) => ({
    run: (required, options = {}) => run(required, options, lifecycle),
    sendUserMessage: async () => 'not-running',
    claimUserMessages: () => [],
  }));
}

export const boot = createAssistantHost<Scope, string, never>;

export function finish(
  lifecycle: RunLifecycle, runId: string, status: 'succeeded' | 'cancelled' = 'succeeded',
): ReturnType<RunLifecycle['finish']> {
  return lifecycle.finish({ runId, status, code: status === 'succeeded' ? 0 : null, signal: null, resumable: false });
}

export function credential(make: ReturnType<typeof stubExecutor>): NonNullable<McpJsonInjectionOptions['credential']> {
  const injection = make.mock.calls[0]?.[1]?.mcpJsonInjection;
  if (!injection?.credential) throw new Error('host did not configure a callback credential');
  return injection.credential;
}
