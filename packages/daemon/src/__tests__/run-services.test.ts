import { expect, it } from 'vitest';
import { agentRuntimeFixture, runtimeFixture } from '../agent-executor/__tests__/runtime-fixture.js';
import { createInMemoryEventLog, createDaemonRunServices, createRunLifecycle } from '../index.js';

it('executes a tool registered after construction and audits it with the injected clock', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolExecutorOptions: { now: () => 4242 } });
  const { run } = await lifecycle.start({ contextRef: 'chat' });
  const call = { principal: { id: 'owner' }, run: { id: run.id }, toolId: 'echo', input: 'hello' };

  await expect(toolExecutor.execute(call)).rejects.toThrow(/unknown tool "echo"/);
  registry.register({
    descriptor: { id: 'echo' },
    policy: { authorize: () => 'allow' },
    handler: async ({ input }) => ({ echoed: input }),
  });

  const result = await toolExecutor.execute(call);
  expect(result).toMatchObject({ status: 'completed', output: { echoed: 'hello' } });
  const audit = toolExecutor.getAuditRecord({ executionId: result.executionId });
  expect(audit).toMatchObject({ toolId: 'echo', runId: run.id, principalId: 'owner' });
  expect(audit?.events[0]).toMatchObject({ phase: 'requested', at: 4242 });
  await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
});

it('binds the real agent executor to the supplied lifecycle', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { bindAgentExecutor } = createDaemonRunServices({ lifecycle });
  const executor = bindAgentExecutor({
    runtime: runtimeFixture(), hostEnv: {}, agentRuntime: agentRuntimeFixture({ getAgentDef: () => null }),
  });
  const { run } = await lifecycle.start({ contextRef: 'chat' });

  await expect(executor.run({ runId: run.id, agentId: 'missing', prompt: 'hello', cwd: '/work' }))
    .rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' });
  await expect(lifecycle.get({ runId: run.id })).resolves.toMatchObject({ state: 'failed' });
});

it('passes resolved defaults to injected factories and removes the inbox under a hosted lock', () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const options: unknown[] = [];
  const peerTurns = { record: () => {} };
  const services = createDaemonRunServices({ lifecycle }, {
    peerTurns,
    makeAgentExecutor(_required, optional) {
      options.push(optional?.liveChats);
      return { run: async () => {}, sendUserMessage: async () => 'not-running', claimUserMessages: () => [] };
    },
  });
  const runtime = { runtime: runtimeFixture(), hostEnv: {}, agentRuntime: agentRuntimeFixture() };
  services.bindAgentExecutor(runtime);
  services.bindAgentExecutor(runtime, { liveChats: { allow: true, multiPrincipal: true } });
  services.bindAgentExecutor(runtime, { liveChats: { mailbox: false } });
  expect(options[2]).toMatchObject({ allow: true, mailbox: false });
  expect(options[2]).not.toHaveProperty('inbox');
  services.bindAgentExecutor(runtime, { liveChats: { peerTurns: undefined } });
  expect(options[3]).toHaveProperty("peerTurns", peerTurns);
  expect(options[0]).toMatchObject({ allow: true, idleMs: 900_000, dormantLeaseMs: 604_800_000,
    hold: expect.any(Function), inbox: { hold: expect.any(Function) }, peerTurns: { record: expect.any(Function) } });
  expect(options[1]).toMatchObject({ allow: false });
  expect(options[1]).not.toHaveProperty('inbox');
});
