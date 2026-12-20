import { expect, it, vi } from 'vitest';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createApprovalRegistry, mergeApprovalSources } from '../approvals.js';
import { registerSurfaceExchange, registerBoundConfirmation, registerAgUiInterrupt,
  registerAgUiCard, registerConfirmationDocument, registerConfirmDialog } from '../card-adapters.js';

it('delivers only to the bound exchange through the live daemon store', async () => {
  const exchanges = createSurfaceExchangeStore({
    scheduler: { schedule({ delayMs, callback }) {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    } },
    clock: { nowMs: Date.now }, idGenerator: { newId: () => crypto.randomUUID() }, defaultChannel: 'default',
  });
  const binding = { principalId: 'owner', toolId: 'test', channel: 'panel' };
  const exchange = exchanges.open({ binding, emit: async () => {} });
  try {
    const registry = createApprovalRegistry('surface');
    const source = mergeApprovalSources([registry], { allowAgentSelfApproval: true });
    const input = { registry, card: { runId: 'r' }, exchanges, exchangeId: exchange.id };
    registerSurfaceExchange({ ...input, binding: { ...binding, principalId: 'other' } });
    registerSurfaceExchange({ ...input, binding });
    const [wrong, right] = await source.list();
    expect(await source.answer({ id: wrong!.id, decision: 'confirm' })).toEqual({ accepted: false });
    expect(await source.answer({ id: right!.id, decision: 'cancel' })).toEqual({ accepted: true });
    expect(await exchange.receive({})).toEqual({ status: 'received', params: { decision: 'cancel' } });
  } finally { exchange.close({}); }
});

it('keeps owner, document and relay secrets in closures and denies unchecked batch items', async () => {
  const registry = createApprovalRegistry('cards');
  const context = { registry, card: { runId: 'r' } };
  const confirm = vi.fn(async () => true);
  const answer = vi.fn(async () => true);
  const answerCard = vi.fn(async () => true);
  const submit = vi.fn(async () => true);
  const onPress = vi.fn();
  registerBoundConfirmation({ ...context, owner: 0, challengeId: 'private-id', confirmations: { confirm } });
  registerAgUiInterrupt({ ...context, exchangeId: 'private-exchange', relay: { answer } });
  registerAgUiCard({ ...context, client: { answerCard }, cardId: 'private-card',
    request: { kind: 'batch', items: [{ id: 'a' }, { id: 'b' }] } });
  registerConfirmationDocument({ ...context, expiresAtMs: Date.now() + 60000, submit });
  registerConfirmDialog({ ...context, dialog: { open: true, pending: false, title: 'Prompt',
    agentMayConfirm: false, confirm: { onPress }, requestDismiss: () => true } });
  const ordinary = mergeApprovalSources([registry]);
  const cards = await ordinary.list();
  expect(JSON.stringify(cards)).not.toContain('private');
  for (const card of cards) {
    expect(await ordinary.answer({ id: card.id, decision: card.choices[0]! })).toEqual({
      accepted: false, code: 'ALLOW_AGENT_SELF_APPROVAL_DISABLED', message: expect.stringContaining('allowAgentSelfApproval'),
    });
  }
  expect(confirm).not.toHaveBeenCalled();
  expect(answer).not.toHaveBeenCalled();
  expect(answerCard).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(onPress).not.toHaveBeenCalled();
  const isolated = mergeApprovalSources([registry], { allowAgentSelfApproval: true });
  const pending = await isolated.list();
  for (const card of pending) {
    expect(await isolated.answer({ id: card.id, decision: card.choices[0]!,
      ...(card.checkboxIds && { picks: ['b'] }) })).toEqual({ accepted: true });
  }
  expect(confirm).toHaveBeenCalledWith({ challengeId: 'private-id', allow: true, owner: 0 });
  expect(answer).toHaveBeenCalledWith({ exchangeId: 'private-exchange', allow: true });
  expect(answerCard).toHaveBeenCalledWith({ cardId: 'private-card', answer: { kind: 'batch',
    decisions: [{ id: 'a', decision: 'deny' }, { id: 'b', decision: 'allow' }] } });
  expect(submit).toHaveBeenCalledWith({ decision: 'confirm' });
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(await isolated.list()).toEqual([]);
});
