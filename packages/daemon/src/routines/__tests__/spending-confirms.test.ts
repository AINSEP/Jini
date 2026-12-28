/** A `spendApprovalConfirms` tool shows one card per call: the payment card when the gate asks,
 * otherwise its ordinary confirmation. */
import { applyApprovalPolicy, createToolRegistry, type RunRef, type ToolRegistration, type ToolSpendGate } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createToolExecutor } from '../../tool-executor.js';

const principal = { id: 'owner' };
const descriptor = { id: 'pay', sideEffects: 'spends-money', requiresConfirmation: true, spendApprovalConfirms: true } as const;

function setup({ capPays = false, answers = [] as ('confirm' | 'deny')[], wrapped = false } = {}) {
  const handler = vi.fn(async () => 'paid');
  const release = vi.fn(async () => {});
  const onConfirm = vi.fn(() => answers.shift() ?? 'deny');
  const wrapperAsk = vi.fn(async () => ({ confirmed: true as const }));
  const gate: ToolSpendGate = {
    async request(_input, { approve, signal } = {}) {
      if (capPays) return { decision: 'auto-approved', spendId: 's' };
      return await approve!({ summary: 'pay', signal: signal!, toolId: 'pay', runId: 'r', routineId: 'r' })
        ? { decision: 'approved', spendId: 's' } : { decision: 'declined', spendId: 's', code: 'SPEND_DECLINED', message: 'no' };
    },
    settle: async () => {},
    release,
  };
  const base: ToolRegistration = { descriptor: { ...descriptor, metadata: { approval: { class: 'publish', confirmation: 'policy' } } }, handler, policy: { authorize: () => 'allow' } };
  const registry = createToolRegistry({});
  registry.register(wrapped ? applyApprovalPolicy({ registration: base, classify: () => 'publish', asks: () => true,
    describe: async () => ({}), askHuman: wrapperAsk, notConfirmed: () => 'declined' }, { precondition: 'stateless' }) : base);
  const executor = createToolExecutor({ registry }, { delegate: { onConfirm } });
  const run = (scheduled: boolean): RunRef => scheduled ? { id: 'r', scheduled: true, spendGate: gate } : { id: 'r' };
  const call = (scheduled = true) => executor.execute({ principal, run: run(scheduled), toolId: 'pay', input: {} });
  return { call, handler, release, onConfirm, wrapperAsk };
}

it.each([false, true])('a scheduled call approved on the payment card asks once (wrapped: %s)', async wrapped => {
  const f = setup({ answers: ['confirm'], wrapped });
  await expect(f.call()).resolves.toMatchObject({ status: 'completed', output: 'paid' });
  expect(f.onConfirm).toHaveBeenCalledOnce();
  expect(f.wrapperAsk).not.toHaveBeenCalled();
  expect(f.handler).toHaveBeenCalledOnce();
});

it.each([false, true])('a scheduled call declined on the payment card does not run (wrapped: %s)', async wrapped => {
  const f = setup({ answers: ['deny'], wrapped });
  await expect(f.call()).resolves.toMatchObject({ status: 'confirmation-denied', errorCode: 'SPEND_DECLINED' });
  expect(f.onConfirm).toHaveBeenCalledOnce();
  expect(f.wrapperAsk).not.toHaveBeenCalled();
  expect(f.handler).not.toHaveBeenCalled();
});

it('a cap that paid without asking leaves the ordinary confirmation in place', async () => {
  const f = setup({ capPays: true, answers: ['confirm'] });
  await expect(f.call()).resolves.toMatchObject({ status: 'completed' });
  expect(f.onConfirm).toHaveBeenCalledOnce();
  expect(f.release).not.toHaveBeenCalled();
});

it('declining that confirmation releases the reservation and does not run', async () => {
  const f = setup({ capPays: true, answers: ['deny'] });
  await expect(f.call()).resolves.toMatchObject({ status: 'confirmation-denied' });
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.handler).not.toHaveBeenCalled();
});

it("a cap-paid call of a wrapped tool shows the wrapper's card", async () => {
  const f = setup({ capPays: true, wrapped: true });
  await expect(f.call()).resolves.toMatchObject({ status: 'completed' });
  expect(f.onConfirm).not.toHaveBeenCalled();
  expect(f.wrapperAsk).toHaveBeenCalledOnce();
});

it.each([false, true])('an attended call asks once (wrapped: %s)', async wrapped => {
  const f = setup({ answers: ['confirm'], wrapped });
  await expect(f.call(false)).resolves.toMatchObject({ status: 'completed' });
  expect(f.onConfirm.mock.calls.length + f.wrapperAsk.mock.calls.length).toBe(1);
});
