import { expect, it, vi } from 'vitest';
import { requireHumanConfirm } from '@jini-ai/daemon/surface-exchanges/human-confirm';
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
    expect(await exchange.receive({})).toEqual({ status: 'received', params: { decision: 'cancel' }, respondedBy: 'agent' });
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


it('lets the agent answer the daemon card for its own pending tool call', async () => {
  const surfaceExchanges = createSurfaceExchangeStore({
    scheduler: { schedule({ delayMs, callback }) {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    } },
    clock: { nowMs: Date.now }, idGenerator: { newId: () => 'owner-exchange-id' }, defaultChannel: 'default',
  });
  const auditResponse = vi.fn();
  const approvalCards = createApprovalRegistry('tool', { auditResponse });
  const source = mergeApprovalSources([approvalCards], { allowAgentSelfApproval: true });
  const signal = new AbortController().signal;
  const receipt = vi.fn();
  const rendered = vi.fn(async () => {});
  const emitSurface = Object.assign(rendered, {
    exchangeLifetime: { signal, runId: 'agent-run', toolId: 'delete', principalId: 'agent', retry: async () => {} },
  });
  const pending = requireHumanConfirm({
    ctx: { principal: { id: 'agent' }, run: { id: 'agent-run' }, signal, executionId: 'call', input: {} },
    surfaces: { surfaceExchanges, approvalCards, approvalReceiptsFor: () => ({ onApprovalReceipt: receipt }) },
    spec: { toolId: 'delete', errorCode: 'DELETE', title: 'Owner-facing title', details: [], confirmLabel: 'Confirm' },
    requireDeleteGrant: async () => {},
    render: () => ({ type: 'resource', resource: { uri: 'ui://approval', mimeType: 'text/html', text: 'owner-only form' } }),
  }, { emitSurface });
  await vi.waitFor(() => expect(rendered).toHaveBeenCalledOnce());
  const [card] = await source.list();
  expect(card).toEqual({ id: expect.any(String), source: 'tool', runId: 'agent-run', title: 'delete', choices: ['confirm', 'cancel'], humanOnly: true });
  expect(await source.answer({ id: card!.id, decision: 'confirm' })).toEqual({ accepted: true });
  expect(await pending).toEqual({ confirmed: true, respondedBy: 'agent' });
  expect(await source.list()).toEqual([]);
  expect(receipt.mock.calls).toEqual([
    [{ receipt: { exchangeId: 'owner-exchange-id', kind: 'open' }, runId: 'agent-run', principalId: 'agent' }, {}],
    [{ receipt: { exchangeId: 'owner-exchange-id', kind: 'answered', confirmed: true, respondedBy: 'agent' }, runId: 'agent-run', principalId: 'agent' }, {}],
  ]);
  expect(auditResponse).toHaveBeenCalledExactlyOnceWith({
    approvalId: expect.not.stringMatching(/owner-exchange-id/), respondedBy: 'agent', decision: 'confirm',
  });
});
