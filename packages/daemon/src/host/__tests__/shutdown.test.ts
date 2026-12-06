import { expect, it, vi } from 'vitest';
import { boot, credential, finish, fixture, gate, PRIVATE, stubExecutor, URL } from './fixture.js';

it('gives turn planning the future run id without admitting the run early', async () => {
  const f = fixture();
  const plan = f.plan.getMockImplementation()!;
  f.plan.mockImplementationOnce(async (input) => {
    expect(await f.eventLog.listRunIds({})).toEqual([]);
    return plan(input);
  });
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(async ({ runId }, _, lifecycle) => {
    await finish(lifecycle, runId, 'succeeded');
  }) });
  const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'plan guidance' });
  expect(f.plan.mock.calls[0]?.[0]).toMatchObject({ runId });
  await host.lifecycle.waitForTerminal({ runId });
  await host.close({});
});

it('leaves failed bind cleanup with the app and never builds an executor', async () => {
  const f = fixture();
  const error = new Error('bind refused');
  f.app.listen.mockRejectedValueOnce(error);
  const makeAgentExecutor = stubExecutor();
  await expect(boot(f.required, { makeAgentExecutor })).rejects.toBe(error);
  expect(f.app.close).not.toHaveBeenCalled();
  expect(makeAgentExecutor).not.toHaveBeenCalled();
});

it('releases the bound listener after executor construction throws, preserving the original error', async () => {
  const f = fixture();
  const original = new Error('executor construction failed');
  const makeAgentExecutor = stubExecutor().mockImplementationOnce(() => { throw original; });
  f.app.close.mockRejectedValueOnce(new Error(PRIVATE));
  await expect(boot(f.required, { makeAgentExecutor })).rejects.toBe(original);
  expect(f.app.close).toHaveBeenCalledExactlyOnceWith({}, { signal: f.controller.signal });
  expect(f.dispose).toHaveBeenCalledTimes(1);
  expect(f.diagnostics.entries).toHaveLength(1);
  expect(JSON.stringify(f.diagnostics.entries)).not.toContain(PRIVATE);
});

it.each(['http://localhost:4321', 'http://127.0.0.1:4321/api', 'http://user@127.0.0.1:4321', 'http://127.0.0.1:4321?x=1', 'http://127.0.0.1:4321/\\evil', 'https://127.0.0.1:4321'])(
  'releases a listener that returns an invalid MCP origin (%s)', async url => {
    const f = fixture();
    f.app.listen.mockResolvedValueOnce({ url, close: f.app.close });
    const makeAgentExecutor = stubExecutor();
    await expect(boot(f.required, { makeAgentExecutor })).rejects.toThrow(/IPv4 loopback/);
    expect(f.app.close).toHaveBeenCalledTimes(1);
    expect(makeAgentExecutor).not.toHaveBeenCalled();
  },
);

it('cancels and revokes a live run, drains its audit, and closes one listener across double-close', async () => {
  const f = fixture();
  const blockedWrite = gate();
  const cancellation = gate();
  f.appendToolGap.mockImplementationOnce(() => blockedWrite.promise);
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    lifecycle.onCancelRequested({ runId, listener: () => { cancellation.release(); void finish(lifecycle, runId, 'cancelled'); } });
    await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 'audit-1', name: 'Bash', input: { command: 'ls' } } } });
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'run' }, { scope: { name: 'one' } });
  const authorization = `Bearer ${await credential(make)({ runId })}`;
  const auth = f.app.prepare.mock.calls[0]![0].authenticate;
  expect(auth({ authorization })).toEqual({ allowed: true, caller: { runId, principalId: 'owner' } });
  const closing = host.close({});
  expect(host.close({})).toBe(closing);
  expect(auth({ authorization })).toMatchObject({ allowed: false, status: 401 });
  await expect(host.startTurn({ agentId: 'agent-a', prompt: 'too late' })).rejects.toMatchObject({ name: 'AssistantHostError', message: 'The assistant host is closed.' });
  await cancellation.promise;
  expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('cancelled');
  expect(f.appendToolGap).toHaveBeenCalledTimes(1);
  expect(f.app.close).not.toHaveBeenCalled();
  blockedWrite.release();
  await closing;
  expect(host.scopeOf({ runId })).toBeNull();
  expect(f.app.close).toHaveBeenCalledExactlyOnceWith({}, { signal: f.controller.signal });
  expect(f.dispose).toHaveBeenCalledExactlyOnceWith({});
  expect(f.diagnostics.entries).toEqual([]);
});

it.each(['signals', 'policy', 'connector'] as const)('does not admit a turn after late %s preflight', async phase => {
  const f = fixture();
  const entered = gate();
  const blocked = gate();
  if (phase === 'signals') f.readSignals.mockImplementationOnce(async () => { entered.release(); await blocked.promise; return 'late'; });
  if (phase === 'policy') f.plan.mockImplementationOnce(async () => {
    entered.release(); await blocked.promise;
    return { prompt: 'late', cwd: '/work', runOptions: {}, auditLocation: 'general', allowPersonalMcpSetup: true };
  });
  if (phase === 'connector') f.prepareMcp.mockImplementationOnce(async () => { entered.release(); await blocked.promise; });
  const run = vi.fn(async () => {});
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(run) });
  const starting = host.startTurn({ agentId: 'agent-a', prompt: 'late' });
  const refused = expect(starting).rejects.toThrow(/closed/);
  await entered.promise;
  await host.close({});
  blocked.release();
  await refused;
  expect(await f.eventLog.listRunIds({})).toEqual([]);
  expect(run).not.toHaveBeenCalled();
  if (phase !== 'connector') expect(f.prepareMcp).not.toHaveBeenCalled();
});

it('terminalizes a run whose durable start completes after close seals admission', async () => {
  const f = fixture();
  const entered = gate();
  const unblock = gate();
  const append = f.eventLog.append;
  vi.spyOn(f.eventLog, 'append').mockImplementation(async (args, options) => {
    if (args.event === 'start') { entered.release(); await unblock.promise; }
    return append(args, options);
  });
  const run = vi.fn(async () => {});
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(run) });
  const refused = expect(host.startTurn({ agentId: 'agent-a', prompt: 'late' })).rejects.toThrow(/closed/);
  await entered.promise;
  const closing = host.close({});
  unblock.release();
  await refused;
  await closing;
  const [id] = await f.eventLog.listRunIds({});
  expect((await host.lifecycle.get({ runId: id! }))?.state).toBe('cancelled');
  expect(run).not.toHaveBeenCalled();
});

it('releases the listener and reports once on a terminal drain deadline, even when close also rejects', async () => {
  const f = fixture();
  const cancellation = gate();
  f.app.close.mockRejectedValueOnce(new Error('listener close refused'));
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    lifecycle.onCancelRequested({ runId, listener: cancellation.release });
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  expect(host.daemonUrl).toBe(URL);
  const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'hold' }, { scope: { name: 'one' } });
  const authorization = `Bearer ${await credential(make)({ runId })}`;
  const closing = host.close({});
  await cancellation.promise;
  f.controller.abort(new Error('drain expired'));
  await closing;
  expect(host.scopeOf({ runId })).toBeNull();
  expect(f.app.prepare.mock.calls[0]![0].authenticate({ authorization })).toMatchObject({ allowed: false, status: 401 });
  expect(f.app.close).toHaveBeenCalledExactlyOnceWith({}, { signal: f.controller.signal });
  expect(f.dispose).toHaveBeenCalledTimes(1);
  expect(f.diagnostics.entries).toHaveLength(1);
  expect(JSON.stringify(f.diagnostics.entries)).toContain('drain expired');
});

it('reports a listener close failure even when there are no live runs', async () => {
  const f = fixture();
  f.app.close.mockRejectedValueOnce(new Error('listener close refused'));
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor() });
  await host.close({});
  expect(f.diagnostics.entries).toHaveLength(1);
  expect(JSON.stringify(f.diagnostics.entries)).toContain('listener close refused');
});

it('does not lose an admitted run when the durable append reenters close', async () => {
  const f = fixture();
  const run = vi.fn(async () => {});
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(run) });
  const append = f.eventLog.append;
  let closing: Promise<void> | undefined;
  vi.spyOn(f.eventLog, 'append').mockImplementation(async (args, options) => {
    if (args.event === 'start') closing = host.close({});
    return append(args, options);
  });
  await expect(host.startTurn({ agentId: 'agent-a', prompt: 'late' })).rejects.toThrow(/closed/);
  expect(closing).toBe(host.close({}));
  await closing;
  const [id] = await f.eventLog.listRunIds({});
  expect((await host.lifecycle.get({ runId: id! }))?.state).toBe('cancelled');
  expect(run).not.toHaveBeenCalled();
  expect(f.app.close).toHaveBeenCalledTimes(1);
});

it('does not dispatch after close cancels a run whose audit replay is pending', async () => {
  const f = fixture();
  const replaying = gate();
  const releaseReplay = gate();
  const run = vi.fn(async () => {});
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(run) });
  const replay = f.eventLog.replay;
  vi.spyOn(f.eventLog, 'replay').mockImplementationOnce(async args => {
    replaying.release();
    await releaseReplay.promise;
    return replay(args);
  });
  const refused = expect(host.startTurn({ agentId: 'agent-a', prompt: 'late' })).rejects.toThrow(/closed/);
  await replaying.promise;
  await host.close({});
  expect(f.app.close).toHaveBeenCalledTimes(1);
  releaseReplay.release();
  await refused;
  const [id] = await f.eventLog.listRunIds({});
  expect((await host.lifecycle.get({ runId: id! }))?.state).toBe('cancelled');
  expect(run).not.toHaveBeenCalled();
});

it.each([0, 1, 2, 3, 4])('leaves no live run when close lands %i microtasks after the last preflight', async depth => {
  const f = fixture();
  let host: Awaited<ReturnType<typeof boot>> | undefined;
  let closing: Promise<void> | undefined;
  f.prepareMcp.mockImplementationOnce(async () => {
    let chain = Promise.resolve();
    for (let i = 0; i < depth; i += 1) chain = chain.then(() => {});
    void chain.then(() => { closing = host!.close({}); });
  });
  const run = vi.fn(async () => {});
  host = await boot(f.required, { makeAgentExecutor: stubExecutor(run) });
  await expect(host.startTurn({ agentId: 'agent-a', prompt: 'racing close' })).rejects.toThrow(/closed/);
  await closing;
  for (const runId of await f.eventLog.listRunIds({})) {
    expect((await host.lifecycle.get({ runId }))?.state).toBe('cancelled');
  }
  expect(run).not.toHaveBeenCalled();
});

it('closes the listener without a signal when deadline creation fails and reports the first failure', async () => {
  const f = fixture();
  f.deadline.mockImplementationOnce(() => { throw new Error('deadline creation failed'); });
  f.app.close.mockRejectedValueOnce(new Error('secondary listener failure'));
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor() });
  await host.close({});
  expect(f.deadline).toHaveBeenCalledExactlyOnceWith({});
  expect(f.app.close.mock.calls).toEqual([[{}]]);
  expect(f.dispose).not.toHaveBeenCalled();
  expect(f.diagnostics.entries).toHaveLength(1);
  expect(f.diagnostics.entries[0]).toMatchObject({ meta: { step: 'Close assistant host' } });
  expect(f.diagnostics.reports[0]).toMatchObject({ context: { operation: 'assistant-host.close' } });
  expect(JSON.stringify(f.diagnostics.entries)).toContain('deadline creation failed');
  expect(JSON.stringify(f.diagnostics.entries)).not.toContain('secondary listener failure');
});

it('reports deadline disposal failure after successfully closing the listener', async () => {
  const f = fixture();
  f.dispose.mockImplementationOnce(() => { throw new Error('deadline disposal failed'); });
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor() });
  await host.close({});
  expect(f.app.close).toHaveBeenCalledExactlyOnceWith({}, { signal: f.controller.signal });
  expect(f.dispose).toHaveBeenCalledExactlyOnceWith({});
  expect(f.diagnostics.entries).toHaveLength(1);
  expect(f.diagnostics.entries[0]).toMatchObject({ meta: { step: 'Close assistant host' } });
  expect(f.diagnostics.reports[0]).toMatchObject({ context: { operation: 'assistant-host.close' } });
  expect(JSON.stringify(f.diagnostics.entries)).toContain('deadline disposal failed');
});
