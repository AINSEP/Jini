import type { SurfaceExchangeStore, SurfaceExchangeBinding } from '@jini-ai/core';
import type { ApprovalRegistry } from './approvals.js';
import type { PendingApproval } from './contracts.js';

type Details = Omit<PendingApproval, 'id' | 'choices' | 'checkboxIds'>;
type CardContext = { registry: ApprovalRegistry; card: Details };

/** Register on presentation and dispose on settlement, replacement or unmount.
 * Only the owner closure receives the exchange ID, principal and channel. */
export function registerSurfaceExchange({ registry, card, exchanges, exchangeId, binding }: CardContext & {
  exchanges: Pick<SurfaceExchangeStore, 'deliver'>;
  exchangeId: string;
  binding: SurfaceExchangeBinding;
}) {
  const { principalId, toolId, channel } = binding;
  return registry.register({ humanOnly: true, ...card, choices: ['confirm', 'cancel'] }, ({ decision }, respondedBy) =>
    exchanges.deliver({ principalId, exchangeId, params: { decision } },
      { toolId, respondedBy, ...(channel !== undefined && { channel }) }).ok);
}

export function registerBoundConfirmation<Owner>({ registry, card, confirmations, challengeId, owner }: CardContext & {
  challengeId: string;
  owner?: Owner;
  confirmations: { confirm(input: { challengeId: string; allow: boolean; owner?: Owner }): Promise<boolean> };
}) {
  return registry.register({ humanOnly: true, ...card, choices: ['allow', 'deny'] }, ({ decision }) =>
    confirmations.confirm({ challengeId, allow: decision === 'allow', ...(owner !== undefined && { owner }) }));
}

export function registerAgUiInterrupt({ registry, card, relay, exchangeId }: CardContext & {
  exchangeId: string;
  relay: { answer(input: { exchangeId: string; allow: boolean }): Promise<boolean> };
}) {
  return registry.register({ humanOnly: true, ...card, choices: ['allow', 'deny'] }, ({ decision }) =>
    relay.answer({ exchangeId, allow: decision === 'allow' }));
}

type CardAnswer = { kind: 'choice'; value: string } |
  { kind: 'batch'; decisions: { id: string; decision: 'allow' | 'deny' }[] };
/** A subset grants only the checked items. Omitted picks never imply grant-all. */
export function registerAgUiCard({ registry, card, cardId, request, client }: CardContext & {
  cardId: string;
  request: { kind: 'batch'; items: readonly { id: string }[] } | { kind: 'choice'; choices: readonly string[] };
  client: { answerCard(input: { cardId: string; answer: CardAnswer }): Promise<boolean> };
}) {
  if (request.kind === 'choice') {
    return registry.register({ humanOnly: true, ...card, choices: request.choices }, ({ decision }) =>
      client.answerCard({ cardId, answer: { kind: 'choice', value: decision } }));
  }
  const checkboxIds = request.items.map(item => item.id);
  return registry.register({ humanOnly: true, ...card, choices: ['submit', 'deny'], checkboxIds }, ({ decision, picks }) =>
    client.answerCard({ cardId, answer: { kind: 'batch', decisions: checkboxIds.map(id => ({
      id, decision: decision === 'submit' && picks?.includes(id) ? 'allow' : 'deny',
    })) } }));
}

/** Use the document's normal submit path, including binding checks and execution.
 * Redeeming a token directly here would consume it without performing the action. */
export function registerConfirmationDocument({ registry, card, expiresAtMs, submit }: CardContext & {
  expiresAtMs: number;
  submit(input: { decision: 'confirm' | 'cancel' }): Promise<boolean>;
}) {
  return registry.register({ humanOnly: true, ...card, expiresAt: expiresAtMs, choices: ['confirm', 'cancel'] },
    ({ decision }) => submit({ decision: decision === 'confirm' ? 'confirm' : 'cancel' }));
}

export function registerConfirmDialog({ registry, card, dialog }: CardContext & {
  dialog: {
    open: boolean; pending: boolean; title: string; agentMayConfirm: boolean;
    confirm: { onPress?: (input: Record<string, never>) => void | Promise<void> };
    requestDismiss(input: { reason: 'cancel-button' }): boolean;
  };
}) {
  if (!dialog.open || dialog.pending) return () => {};
  return registry.register({ ...card, title: dialog.title, choices: ['confirm', 'cancel'],
    humanOnly: !!card.humanOnly || !dialog.agentMayConfirm }, async ({ decision }) => {
    if (decision === 'cancel') return dialog.requestDismiss({ reason: 'cancel-button' });
    if (!dialog.confirm.onPress) return false;
    await dialog.confirm.onPress({});
    return true;
  });
}
