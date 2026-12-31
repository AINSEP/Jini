/**
 * @module @jini-ai/server/approval-cards
 *
 * Approval cards for `createLocalNodeDaemon`: a store of pending cards, the
 * card document, and the one route that takes an answer. Pass the result as `approvalCards`.
 *
 * An answer counts only from the signed-in person the card was raised for. The host says who that
 * is; there is deliberately no default. A loopback request is not a sign-in: the agent's own shell
 * can send one.
 */
import { isDeepStrictEqual } from 'node:util';
import { classifyToolCallApproval, type PersonalToolCall } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import { SURFACE_EXCHANGE_ID_PARAM, type Principal, type SurfaceExchangeStore } from '@jini-ai/core';
import type { KnownFreeCallPort, PersonalToolApprovalPort } from '@jini-ai/core';
import { jsonErrorResponse, jsonResponse, readJsonBody, type ServerRoute } from '@jini-ai/core/contracts/server';
import type { Clock } from '@jini-ai/core/primitives';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { DEFAULT_APPROVAL_CARDS, type ApprovalCardsSettings, type ReadApprovalCards } from '@jini-ai/core/settings';
import type { RunLifecycle } from '@jini-ai/daemon';
import { deliverSurfaceCallback, type DaemonRouteHost } from '@jini-ai/daemon/http';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { askOnce, createSurfaceExchangeStore, DEFAULT_SURFACE_IDLE_TTL_MS } from '@jini-ai/daemon/surface-exchanges';
import { createAgentPermissionApprovals, type FederatedConfirmationSpec, type FederatedHumanConfirmOutcome } from '@jini-ai/mcp/federation/approvals';
import { buildConfirmationSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import type { ApprovalCardsAdapter } from '../approval-cards-port.js';

export type { ApprovalCardPorts, ApprovalCardsAdapter, BoundApprovalCards } from '../approval-cards-port.js';

/** Where a card's buttons post. A host chat passes this to `createMcpUiToolCaller` as `path`. */
export const APPROVAL_CARD_ANSWER_PATH = '/api/approval-cards/answer';

const NATIVE_DELETE_TOOL_ID = 'native__delete';
const PRESET_OUTBOUND_TOOLS: ReadonlySet<string> = new Set([
  'send_email', 'resend_email', 'send_message', 'send_dm', 'send_sms', 'send_newsletter',
  'post_message', 'post_comment', 'post_social_message',
]);

export interface ApprovalCardsRequired {
  /** The person a run's cards are for. */
  personForRun(required: { readonly runId: string }): Principal | Promise<Principal>;
  /** The signed-in person behind an answer request, from the host's own session; `undefined` refuses it. */
  resolvePerson(required: { readonly headers: { get(name: string): string | null } }): Principal | undefined | Promise<Principal | undefined>;
  /** Calls the host knows to be free, such as a paid tool's price check. */
  readonly isKnownFreeCall?: KnownFreeCallPort;
}

export interface ApprovalCardsOptions {
  /** Share one host-owned store between the daemon's approval ports and answer route. */
  readonly surfaceExchanges?: SurfaceExchangeStore;
  /** The person's Approval cards setting; omitted, the defaults apply. */
  readonly readApprovalCards?: ReadApprovalCards;
}

interface CardContext {
  readonly principal: Principal;
  readonly run: { readonly id: string };
  readonly signal: AbortSignal;
}

interface Bound {
  readonly store: SurfaceExchangeStore;
  readonly lifecycle: () => RunLifecycle;
  readonly clock: Clock;
}

const refusal = (message: string, expired = false): FederatedHumanConfirmOutcome =>
  ({ confirmed: false, result: { message, ...(expired ? { expired: true } : {}) } });

function cardResource({ exchangeId, spec, expiresAtMs }: { exchangeId: string; spec: FederatedConfirmationSpec; expiresAtMs: number }) {
  const answer = (decision: 'confirm' | 'cancel') => ({ toolName: spec.toolId, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision } });
  return buildConfirmationSurface({
    uri: `ui://jini/approval/${exchangeId}`,
    title: spec.title,
    description: spec.description,
    // Shown open, not folded as code: nobody should approve deleting something they have not seen.
    details: spec.details.map(({ label, value }) => ({ label, value })),
    ...(spec.detailDisclosure === undefined ? {} : { detailDisclosure: spec.detailDisclosure }),
    warning: spec.warning,
    danger: spec.danger,
    confirm: { label: spec.confirmLabel, ...answer('confirm') },
    cancel: { label: 'Cancel', ...answer('cancel') },
    expiresAtMs,
  });
}

/** Raises one card on the run's event stream and waits for the person's answer. */
async function askOnRun({ bound, context, spec }: { bound: Bound; context: CardContext; spec: FederatedConfirmationSpec }): Promise<FederatedHumanConfirmOutcome> {
  if (context.signal.aborted) return refusal('The turn ended before this was approved.');
  const runId = context.run.id;
  const lifecycle = bound.lifecycle();
  const exchange = bound.store.open({
    binding: { toolId: spec.toolId, principalId: context.principal.id },
    emit: async emission => { await lifecycle.emit({ runId, input: { event: 'agent', data: { ...emission.payload, type: emission.channel } as never } }); },
  }, { singleAnswer: true });
  const close = () => exchange.close({});
  context.signal.addEventListener('abort', close, { once: true });
  // Waiting for a person is not a stalled run.
  lifecycle.suspendSlowRunNotice({ runId });
  try {
    const resource = cardResource({ exchangeId: exchange.id, spec, expiresAtMs: bound.clock.nowMs() + DEFAULT_SURFACE_IDLE_TTL_MS });
    const answer = await askOnce({ exchange, emission: { channel: 'mcp-ui', payload: { resource } } });
    if (answer.status === 'expired') return refusal('Nobody answered the approval card before it expired.', true);
    if (answer.status !== 'received') return refusal('The turn ended before this was approved.');
    // Only the literal confirm button proceeds.
    return answer.params['decision'] === 'confirm' ? { confirmed: true } : refusal('The person declined.');
  } finally {
    context.signal.removeEventListener('abort', close);
    lifecycle.resumeSlowRunNotice({ runId });
  }
}

type PendingCard = { context: CardContext; spec: FederatedConfirmationSpec };
type Decision = Promise<FederatedHumanConfirmOutcome>;

function paymentRecipient(input: PersonalToolCall['input']) {
  return input['payee'] ?? input['payeeId'] ?? input['recipient'] ?? input['recipientId'];
}

// Only vary target fields on a named operation. Keep opaque commands and unknown payees separate.
function personalGroup(call: PersonalToolCall): string | undefined {
  const { toolName, serverName, input } = call;
  const risk = classifyToolCallApproval({ toolName, args: input, connectedTool: true });
  if (risk.unreadable || risk.reason === 'unknown' || call.browserAction) return;
  const payee = paymentRecipient(input);
  if (risk.spends && !(typeof payee === 'string' && payee.trim())) return;
  const variable = risk.spends ? /^(?:amount|invoiceId)$/ : /^(?:path|filePath|target|id|fileId|messageId|name)$/;
  const fixed = Object.entries(input).filter(([key, value]) =>
    !variable.test(key) || (typeof value !== 'string' && typeof value !== 'number'));
  if (fixed.length === Object.keys(input).length) return;
  return JSON.stringify([serverName, toolName, risk.reason, risk.actions, payee, fixed]);
}

function combinedSpec(cards: readonly PendingCard[]): FederatedConfirmationSpec {
  const first = cards[0]!.spec;
  if (cards.length === 1) return first;
  const details = cards.flatMap(({ spec }, index) =>
    spec.details.map(row => ({ ...row, label: `${index + 1}. ${row.label}` })));
  // Any card can carry technical details, not only the first.
  const disclosure = cards.find(({ spec }) => spec.detailDisclosure)?.spec.detailDisclosure;
  const disclosed = cards.flatMap(({ spec }) => spec.detailDisclosure?.details ?? []);
  return { ...first, title: `${first.title} (${cards.length})`, details,
    ...(disclosure && { detailDisclosure: { ...disclosure, details: disclosed } }) };
}

// One event-loop turn closes the list before rendering. No decision is cached or transferable
// to a later invocation. A withdrawn member closes the whole pending card.
function batchCards(bound: Bound) {
  const pending = new Map<string, { cards: PendingCard[]; decision: Decision }>();
  return (card: PendingCard, group?: string): Decision => {
    const { spec, context } = card;
    if (!group || spec.alternatives?.length) return askOnRun({ bound, ...card });
    const key = JSON.stringify([context.run.id, context.principal.id, group, spec.toolId, spec.title,
      spec.warning, spec.danger, spec.confirmLabel]);
    const current = pending.get(key);
    if (current) {
      current.cards.push(card);
      return current.decision;
    }
    const cards = [card];
    const decision = new Promise<void>(resolve => setImmediate(resolve)).then(() => {
      pending.delete(key);
      const signal = AbortSignal.any(cards.map(item => item.context.signal));
      return askOnRun({ bound, context: { ...context, signal }, spec: combinedSpec(cards) });
    });
    pending.set(key, { cards, decision });
    return decision;
  };
}

/**
 * The preset previously raised cards for deleting, paying and sending money only, so the other categories were
 * off here. Removing someone's access is filed under `access` but is still a delete.
 * Honor the access setting and hold explicit delivery actions. The wider outbound name matching
 * can classify ordinary edits and publishing as sends, so its use here needs separate review.
 */
function cardPorts({ bound, required, readApprovalCards }: { bound: Bound; required: ApprovalCardsRequired; readApprovalCards: ReadApprovalCards }) {
  const ask = batchCards(bound);
  const approvals = (settings: ApprovalCardsSettings, group?: string) => createAgentPermissionApprovals<CardContext, SurfaceExchangeStore>({
    surfaceExchanges: bound.store,
    humanConfirm: { ask: card => ask(card, group) },
    contextFor: async ({ runId, signal }) => ({ principal: await required.personForRun({ runId }), run: { id: runId }, signal }),
  }, { readApprovalCards: () => settings, ...(required.isKnownFreeCall ? { isKnownFreeCall: required.isKnownFreeCall } : {}) });
  const settingsFor = async ({ runId }: { runId: string }) => {
    const person = await required.personForRun({ runId });
    return { person, settings: await readApprovalCards({ principalId: person.id }) };
  };
  return {
    // No `approveUnattended`: an unattended run keeps refusing every personal tool call.
    personalToolApproval: {
      async approve(call, context) {
        const snapshot = { ...call, input: structuredClone(call.input) };
        const { person, settings } = await settingsFor({ runId: context.turnId });
        const outbound = settings.outbound && PRESET_OUTBOUND_TOOLS.has(call.toolName.toLowerCase());
        const result = await approvals({ ...settings, outbound, toolChanges: false, browserActions: false },
          personalGroup(snapshot)).personalToolApproval.approve(snapshot, { ...context, principalId: person.id });
        return isDeepStrictEqual(snapshot, call) ? result : { approved: false, reason: 'The arguments changed. Ask again for the updated call.' };
      },
    } satisfies PersonalToolApprovalPort,
    nativeDeleteApproval: {
      async requestApproval(proposal: Parameters<ReturnType<typeof approvals>['nativeDeleteApproval']['requestApproval']>[0],
        context: Parameters<ReturnType<typeof approvals>['nativeDeleteApproval']['requestApproval']>[1]) {
        const snapshot = structuredClone(proposal);
        const { settings } = await settingsFor({ runId: context.turnId });
        if (!settings.deletion) return { approved: true as const };
        const group = snapshot.mode === 'targets' ? JSON.stringify(['delete', context.workspaceRoot]) : undefined;
        const result = await approvals(settings, group).nativeDeleteApproval.requestApproval(snapshot, context);
        return isDeepStrictEqual(snapshot, proposal) ? result : { approved: false, reason: 'The targets changed. Ask again for the updated deletion.' };
      },
    },
  };
}

/** The one place an answer enters. It never runs a tool: it only completes a waiting card. */
function answerRoute({ bound, required, host }: { bound: Bound; required: ApprovalCardsRequired; host: DaemonRouteHost }): ServerRoute {
  return {
    method: 'POST',
    path: APPROVAL_CARD_ANSWER_PATH,
    handler: async ({ request }) => {
      // Who is asking is settled before the body is read.
      const person = await required.resolvePerson({ headers: request.headers });
      if (!person) return jsonResponse({ status: 401, body: { error: 'Sign in to answer this card.', code: 'UNAUTHENTICATED' } });
      const read = await readJsonBody({ request }, { maxBytes: host.jsonBodyMaxBytes });
      if (!read.ok) return jsonErrorResponse({ error: read.error });
      const body: Record<string, unknown> = isNonArrayRecord({ value: read.value }) ? read.value as Record<string, unknown> : {};
      const candidate = { value: body['params'] };
      const params = isNonArrayRecord(candidate) ? candidate.value : {};
      const toolName = body['toolName'];
      const exchangeId = params[SURFACE_EXCHANGE_ID_PARAM];
      if (typeof toolName !== 'string' || typeof exchangeId !== 'string') {
        return jsonResponse({ status: 400, body: { error: 'Not an approval card answer.', code: 'VALIDATION_ERROR' } });
      }
      return deliverSurfaceCallback({
        store: bound.store, exchangeId, principalId: person.id, toolId: toolName, params, scheduler: host.scheduler, signal: request.signal,
        admit: ({ toolId }) => toolId === NATIVE_DELETE_TOOL_ID || toolId.startsWith('mcp__'),
      });
    },
  };
}

/**
 * @example createLocalNodeDaemon({ ...config, approvalCards: createApprovalCards({ personForRun, resolvePerson }) })
 */
export function createApprovalCards(required: ApprovalCardsRequired, options: ApprovalCardsOptions = {}): ApprovalCardsAdapter {
  const readApprovalCards = options.readApprovalCards ?? (() => DEFAULT_APPROVAL_CARDS);
  return {
    bind({ lifecycle, clock }) {
      const store = options.surfaceExchanges ?? createSurfaceExchangeStore({ clock, scheduler: createTimeoutScheduler({}),
        idGenerator: { newId: () => randomUUID() }, defaultChannel: 'mcp-ui' });
      const bound: Bound = { store, lifecycle, clock };
      return {
        ports: cardPorts({ bound, required, readApprovalCards }),
        routes: ({ host }) => [answerRoute({ bound, required, host })],
      };
    },
  };
}
