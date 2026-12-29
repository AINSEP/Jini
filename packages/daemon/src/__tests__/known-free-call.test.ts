/** A registration's `isKnownFreeCall` lifts only the payment approval of a scheduled or unattended run. */
import { createToolRegistry, type RunRef, type ToolDescriptor, type ToolRegistration, type ToolSpendGate } from '@jini-ai/core';
import { describe, expect, it, vi } from 'vitest';
import { createToolExecutor } from '../tool-executor.js';
import type { ToolExecutionResult } from '../tool-executor-types.js';

function setup(descriptor: Partial<ToolDescriptor>, isKnownFreeCall?: ToolRegistration['isKnownFreeCall']) {
  const handler = vi.fn(async () => 'done');
  const request = vi.fn<ToolSpendGate['request']>(async () => ({ decision: 'declined', spendId: 's', code: 'SPEND_DECLINED', message: 'no' }));
  const gate: ToolSpendGate = { request, settle: async () => {}, release: async () => {} };
  const registry = createToolRegistry({});
  registry.register({ descriptor: { id: 'media', ...descriptor }, handler, policy: { authorize: () => 'allow' },
    ...(isKnownFreeCall ? { isKnownFreeCall } : {}) });
  const executor = createToolExecutor({ registry });
  const call = (run: RunRef): Promise<ToolExecutionResult> => executor.execute({ principal: { id: 'owner' }, run, toolId: 'media', input: { quoteOnly: true } });
  return { call, handler, request, scheduled: { id: 'r', scheduled: true, spendGate: gate } as RunRef, unattended: { id: 'r', unattended: true } as RunRef };
}

const flags = [{ sideEffects: 'spends-money' }, { scheduledSpendApproval: true }] as const;

describe.each(flags)('a tool with %o', descriptor => {
  it('runs a known free call without a payment approval, scheduled or unattended', async () => {
    const answer = vi.fn(({ input }: { input: unknown }) => (input as { quoteOnly?: boolean }).quoteOnly === true);
    const f = setup(descriptor, answer);
    await expect(f.call(f.scheduled)).resolves.toMatchObject({ status: 'completed' });
    await expect(f.call(f.unattended)).resolves.toMatchObject({ status: 'completed' });
    expect(f.request).not.toHaveBeenCalled();
    expect(f.handler).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['is absent', undefined],
    ['says no', (): boolean => false],
    ['throws', (): never => { throw new Error('boom'); }],
    ['returns a truthy value', () => 'yes' as unknown as boolean],
  ] as const)('keeps both gates when the answer %s', async (_label, answer) => {
    const f = setup(descriptor, answer);
    await expect(f.call(f.scheduled)).resolves.toMatchObject({ status: 'confirmation-denied', errorCode: 'SPEND_DECLINED' });
    await expect(f.call(f.unattended)).resolves.toMatchObject({ status: 'failed' });
    expect(f.handler).not.toHaveBeenCalled();
  });
});

it.each([
  { requiresConfirmation: true },
  { metadata: { approval: { class: 'delete' } } },
] as const)('an unattended run still refuses %o', async descriptor => {
  const f = setup(descriptor as Partial<ToolDescriptor>, () => true);
  await expect(f.call(f.unattended)).resolves.toMatchObject({ status: 'failed' });
  expect(f.handler).not.toHaveBeenCalled();
});
