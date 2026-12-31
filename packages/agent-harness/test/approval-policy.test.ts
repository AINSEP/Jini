import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import { reviewToolCall } from '../src/approvals.js';
import type { AgentHarnessOptions } from '../src/contracts.js';

const context = { turnId: 'turn', chatId: 'chat', cwd: '/work', signal: new AbortController().signal };
const call = (name: string) => ({ name, server: 'site', args: { id: 1 } });

function harness(extra: Partial<AgentHarnessOptions>) {
  const asked: string[] = [];
  const options = {
    provider: 'openai', model: 'fake', apiKey: 'fake-key-for-approval-policy',
    deleteApproval: { async requestApproval() { asked.push('delete'); return { approved: false }; } },
    spendApproval: async () => { asked.push('spend'); return false; },
    personalToolApproval: { async approve() { asked.push('send'); return { approved: false, reason: 'no' }; } },
    ...extra,
  } as AgentHarnessOptions;
  return { asked, options };
}

test('a host policy adds a card to a call Jini would run directly', async () => {
  for (const card of ['delete', 'spend', 'send'] as const) {
    const seen: unknown[] = [];
    const { asked, options } = harness({ approvalPolicy: (required, position) => { seen.push({ required, position }); return card; } });
    assert.notEqual(await reviewToolCall(call('publish_page'), options, context), undefined);
    assert.deepEqual(asked, [card]);
    assert.deepEqual(seen, [{ required: { name: 'publish_page', server: 'site', args: { id: 1 }, sideEffects: undefined }, position: { turnId: 'turn', chatId: 'chat', cwd: '/work' } }]);
  }
});

test('a host policy can also add one where the settings turn Jini’s cards off', async () => {
  const off = { ...DEFAULT_APPROVAL_CARDS, deletion: false, spending: false, outbound: false };
  const { asked, options } = harness({ approvalCards: off, approvalPolicy: async () => 'send' });
  await reviewToolCall(call('delete_record'), options, context);
  assert.deepEqual(asked, ['send']);
});

test('a host policy can never remove or replace Jini’s card', async () => {
  for (const approvalPolicy of [() => undefined, () => 'send' as const]) {
    const { asked, options } = harness({ approvalPolicy });
    await reviewToolCall(call('delete_record'), options, context);
    assert.deepEqual(asked, ['delete']);
  }
});

test('without a policy, or when it asks for nothing, no new card appears', async () => {
  for (const extra of [{}, { approvalPolicy: () => undefined }]) {
    const { asked, options } = harness(extra);
    assert.equal(await reviewToolCall(call('publish_page'), options, context), undefined);
    assert.deepEqual(asked, []);
  }
});

test('a policy that fails refuses the call instead of running it unchecked', async () => {
  const { asked, options } = harness({ approvalPolicy: () => { throw new Error('policy store down'); } });
  assert.match((await reviewToolCall(call('publish_page'), options, context))!, /could not be checked/u);
  assert.deepEqual(asked, []);
});

test('a tool the host gates gets no card from Jini, and the host policy can still add one', async () => {
  const quiet = harness({});
  assert.equal(await reviewToolCall({ ...call('delete_record'), hostGated: true }, quiet.options, context), undefined);
  assert.deepEqual(quiet.asked, []);
  const policy = harness({ approvalPolicy: () => 'send' });
  await reviewToolCall({ ...call('delete_record'), hostGated: true }, policy.options, context);
  assert.deepEqual(policy.asked, ['send']);
});
