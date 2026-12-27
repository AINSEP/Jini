import assert from 'node:assert/strict';
import test from 'node:test';
import { createComputerUseRunMcpServer } from '../rpc.mjs';

function fixture({ caller = { id: 'operator' }, authorized = true } = {}) {
  const signal = new AbortController().signal;
  const approvals = [];
  const calls = [];
  const context = { caller, approval: 'approval-channel' };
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
  return { invoke, tools, calls, approvals, signal, context, schema };
}

test('uses the shared schemas and dispatches to the host service with its authenticated context', async () => {
  const { invoke, tools, calls, approvals, signal, context, schema } = fixture();
  const target = { app: 'editor', window: '7' };
  assert.equal(tools[0].inputSchema, schema);
  assert.deepEqual(await invoke('computer_snapshot', target), { status: 'recorded' });
  assert.deepEqual(calls, [['snapshot', target, signal, context]]);
  assert.deepEqual(approvals, []);
  await invoke('computer_click', target);
  assert.deepEqual(approvals, [{ operation: 'click', args: target, context, signal }]);
  assert.deepEqual(calls[1], ['click', target, signal, context]);
});

test('refuses anonymous calls and declined input before reaching the service', async () => {
  const anonymous = fixture({ caller: null });
  await assert.rejects(anonymous.invoke('computer_snapshot', {}), /authenticated caller/);
  assert.deepEqual(anonymous.calls, []);
  const declined = fixture({ authorized: false });
  await assert.rejects(declined.invoke('computer_click', {}), /not approved/);
  assert.deepEqual(declined.calls, []);
});
