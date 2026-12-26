import { createToolRegistry, type RunRef } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createToolExecutor } from '../../tool-executor.js';
import { requireHumanConfirm } from '../../surface-exchanges/human-confirm.js';
import { createRoutineActionGate } from '../action-gate.js';

const principal = { id: 'owner' };
const approved = { toolId: 'post', input: { channel: 'news', amount: 5 } };

function fixture() {
  const handler = vi.fn(async () => 'done');
  const onConfirm = vi.fn(() => 'deny' as const);
  const registry = createToolRegistry({});
  for (const id of ['post', 'remove']) {
    registry.register({ descriptor: { id, requiresConfirmation: true }, handler, policy: { authorize: () => 'allow' } });
  }
  registry.register({ descriptor: { id: 'pay', requiresConfirmation: true, sideEffects: 'spends-money' }, handler, policy: { authorize: () => 'allow' } });
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
  const call = (run: RunRef, toolId: string, input: unknown) => executor.execute({ principal, run, toolId, input });
  return { call, handler, onConfirm };
}

it('runs the exact approved call once without a card, whatever its key order', async () => {
  const { call, handler, onConfirm } = fixture();
  const run: RunRef = { id: 'run', scheduled: true, actionGate: createRoutineActionGate({ actions: [approved] }) };
  await expect(call(run, 'post', { amount: 5, channel: 'news' })).resolves.toMatchObject({ status: 'completed' });
  expect(onConfirm).not.toHaveBeenCalled();
  await expect(call(run, 'post', approved.input)).resolves.toMatchObject({ status: 'confirmation-denied' });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(handler).toHaveBeenCalledOnce();
});

it.each([
  ['another tool', 'remove', approved.input],
  ['another target', 'post', { channel: 'private', amount: 5 }],
  ['another amount', 'post', { channel: 'news', amount: 6 }],
  ['an extra argument', 'post', { ...approved.input, notify: true }],
])('still asks about %s', async (_case, toolId, input) => {
  const { call, handler, onConfirm } = fixture();
  const run: RunRef = { id: 'run', scheduled: true, actionGate: createRoutineActionGate({ actions: [approved] }) };
  await expect(call(run, toolId, input)).resolves.toMatchObject({ status: 'confirmation-denied' });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(handler).not.toHaveBeenCalled();
});

it.each([
  ['the same call', 'post', approved.input, true],
  ['another tool', 'remove', approved.input, false],
  ['another input', 'post', { channel: 'private', amount: 5 }, false],
])('answers a repeat claim by one execution for %s', (_case, toolId, input, covered) => {
  const gate = createRoutineActionGate({ actions: [approved] });
  expect(gate.claim({ executionId: 'call', ...approved })).toBe(true);
  expect(gate.claim({ executionId: 'call', toolId, input })).toBe(covered);
});

it('still asks in an interactive run that carries the same approvals', async () => {
  const { call, onConfirm } = fixture();
  await call({ id: 'run', actionGate: createRoutineActionGate({ actions: [approved] }) }, 'post', approved.input);
  expect(onConfirm).toHaveBeenCalledOnce();
});

it('leaves a payment to the spending rules', async () => {
  const { call, handler, onConfirm } = fixture();
  const run: RunRef = { id: 'run', scheduled: true, actionGate: createRoutineActionGate({ actions: [{ toolId: 'pay', input: {} }] }) };
  await expect(call(run, 'pay', {})).resolves.toMatchObject({ errorCode: 'SPEND_DECLINED' });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(handler).not.toHaveBeenCalled();
});

it('covers a tool that asks from its own handler, but never an access grant', async () => {
  const ask = (spec: object) => requireHumanConfirm({
    ctx: { executionId: 'call', principal, input: approved.input, signal: new AbortController().signal,
      run: { id: 'run', scheduled: true, actionGate: createRoutineActionGate({ actions: [approved] }) } },
    surfaces: { assertAccessApprover: async () => {} } as never,
    spec: { toolId: 'post', errorCode: 'POST', title: 'Post', description: '', details: [], confirmLabel: 'Post', ...spec } as never,
    requireDeleteGrant: async () => {}, render: vi.fn(),
  });
  await expect(ask({})).resolves.toEqual({ confirmed: true });
  await expect(ask({ access: { resources: [] } })).rejects.toThrow('POST_NO_CONFIRMATION_CHANNEL');
});

const contentAction = {
  toolId: 'post', input: { channel: 'news', text: 'Draft', notify: false },
  varyingContent: { fields: ['text'], maxCallsPerRun: 2 },
};
const contentPolicies = { post: { targetFields: ['channel'], contentFields: ['text'] } };

it('allows content changes for the fixed tool and destination up to the approved call limit', async () => {
  const { call, handler, onConfirm } = fixture();
  const run: RunRef = {
    id: 'run', scheduled: true,
    actionGate: createRoutineActionGate({ actions: [contentAction] }, { contentPolicies }),
  };
  const { input } = contentAction;
  await expect(call(run, 'remove', input)).resolves.toMatchObject({ status: 'confirmation-denied' });
  await expect(call(run, 'post', { ...input, channel: 'private' })).resolves.toMatchObject({ status: 'confirmation-denied' });
  await expect(call(run, 'post', { ...input, notify: true })).resolves.toMatchObject({ status: 'confirmation-denied' });

  await expect(call(run, 'post', { ...input, text: 'First' })).resolves.toMatchObject({ status: 'completed' });
  await expect(call(run, 'post', { ...input, text: 'Second' })).resolves.toMatchObject({ status: 'completed' });
  await expect(call(run, 'post', { ...input, text: 'Third' })).resolves.toMatchObject({ status: 'confirmation-denied' });
  expect(onConfirm).toHaveBeenCalledTimes(4);
  expect(handler).toHaveBeenCalledTimes(2);
});

it('asks when content changes with the setting off and still covers the approved input', () => {
  const gate = createRoutineActionGate({ actions: [contentAction] }, { contentPolicies, allowContentChanges: false });
  const { toolId, input } = contentAction;
  expect(gate.claim({ executionId: 'one', toolId, input: { ...input, text: 'Different' } })).toBe(false);
  expect(gate.claim({ executionId: 'two', toolId, input })).toBe(true);
});

it.each([
  ['no registered policy', contentAction, {}],
  ['a missing explicit target', { ...contentAction, input: { text: 'Draft' } }, contentPolicies],
  ['a requested change to the target', { ...contentAction, varyingContent: { fields: ['channel'], maxCallsPerRun: 2 } }, contentPolicies],
])('requires confirmation for a varying grant with %s', (_label, action, policies) => {
  const gate = createRoutineActionGate({ actions: [action] }, { contentPolicies: policies });
  expect(gate.claim({ executionId: 'call', toolId: action.toolId, input: action.input })).toBe(false);
});

it('keeps the varying allowance for changed content when an exact grant also matches', () => {
  const { toolId, input } = contentAction;
  const actions = [contentAction, { toolId, input }];
  const gate = createRoutineActionGate({ actions }, { contentPolicies });
  expect(gate.claim({ executionId: 'exact', toolId, input })).toBe(true);
  for (const text of ['First', 'Second']) {
    expect(gate.claim({ executionId: text, toolId, input: { ...input, text } })).toBe(true);
  }
  expect(gate.claim({ executionId: 'third', toolId, input: { ...input, text: 'Third' } })).toBe(false);
});
