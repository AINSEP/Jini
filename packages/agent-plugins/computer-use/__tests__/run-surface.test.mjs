import assert from 'node:assert/strict';
import test from 'node:test';
import { createComputerUseRunMcpServer } from '../rpc.mjs';

function fixture({ caller = { id: 'operator' }, authorized = true, run = { id: 'run', signal: new AbortController().signal } } = {}) {
  const signal = new AbortController().signal;
  const approvals = [];
  const calls = [];
  const context = { caller, run, approval: 'approval-channel' };
  const schema = { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] };
  const definition = (name, readOnlyHint) => ({ name, description: name, inputSchema: schema, annotations: { readOnlyHint } });
  const { tools } = createComputerUseRunMcpServer({
    createMcpToolServer: config => config,
    computerMcpTools: () => [definition('computer_snapshot', true), definition('computer_click', false)],
    service: { run(...input) { calls.push(input); return { status: 'recorded' }; } },
    resolveCallContext: () => context,
    approve(input) { approvals.push(input); return authorized; },
  });
  const invoke = (name, args) => tools.find(tool => tool.name === name).handler({ args, ctx: { signal } });
  return { invoke, tools, calls, approvals, context, schema };
}

test('uses the shared schemas and dispatches to the host service with its authenticated context', async () => {
  const { invoke, tools, calls, approvals, context, schema } = fixture();
  const target = { app: 'editor', window: '7' };
  assert.equal(tools[0].inputSchema, schema);
  assert.deepEqual(await invoke('computer_snapshot', target), { status: 'recorded' });
  const callSignal = calls[0][2];
  assert.ok(callSignal instanceof AbortSignal);
  assert.deepEqual(calls, [['snapshot', target, callSignal, context]]);
  assert.deepEqual(approvals, []);
  await invoke('computer_click', target);
  assert.deepEqual(approvals, [{ operation: 'click', args: target, context, signal: calls[1][2] }]);
  assert.deepEqual(calls[1], ['click', target, approvals[0].signal, context]);
});

test('refuses anonymous calls and declined input before reaching the service', async () => {
  const anonymous = fixture({ caller: null });
  await assert.rejects(anonymous.invoke('computer_snapshot', {}), /authenticated caller/);
  assert.deepEqual(anonymous.calls, []);
  const unscoped = fixture({ run: null });
  await assert.rejects(unscoped.invoke('computer_snapshot', {}), /active chat run/);
  assert.deepEqual(unscoped.calls, []);
  const declined = fixture({ authorized: false });
  await assert.rejects(declined.invoke('computer_click', {}), /not approved/);
  assert.deepEqual(declined.calls, []);
});
