import { adaptLegacyAuthorize, buildDomainRegistrations, createApprovalHandler, indexCatalogById, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type ApprovalSteps, type AgentToolSideEffect, type LegacyToolAuthorizeFn, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import type { Money } from '../../money/money.js';
import type { PaymentScope } from '../contract/scope.js';
import type { PaymentsOperatorPort } from '../ops/service.js';
import { requiredText, strictInput } from './input.js';

interface ResolutionTarget { readonly scope: PaymentScope; readonly paymentId: string; readonly amount: Money }
/** The host renders these stored payment facts with the proposed, human-verified outcome. */
export interface CommerceResolutionApprovalDescription {
  readonly orderId: string;
  readonly paymentId: string;
  readonly amount: Money;
  readonly mode: PaymentScope['mode'];
  readonly outcome: 'succeeded' | 'failed';
  readonly reason: string;
}
export interface CommerceResolutionToolsRequired {
  readonly workspaceId: string;
  readonly authorize: LegacyToolAuthorizeFn;
  readonly operator: Pick<PaymentsOperatorPort, 'resolveUnknown'>;
  readonly askHuman: ApprovalSteps<unknown, CommerceResolutionApprovalDescription>['askHuman'];
  /** Host derives the original payment scope and amount from storage, never tool input. */
  readonly targetFor: (required: { orderId: string }) => Promise<ResolutionTarget | null>;
}
const permission = 'commerce.payments.manage';
const name = 'commerce_resolve_unknown';
/** Declared resolution contract for hosts that audit their assembled tool catalogs. */
export const commerceResolutionToolCatalog: AgentToolDefinition[] = [{
  name,
  purpose: 'Record a human-verified outcome for a stuck or unknown order payment.',
  metadata: {
    search: {
      keywords: 'resolve stuck unknown payment order outcome reconcile ledger',
      queries: [
        'Mark a stuck order payment as failed after checking with the payment provider.',
        'Record the verified result for a payment stuck in unknown status.',
      ],
    },
  },
  sideEffects: 'mutates-durable-state', authorization: { permission }, actorClassRule: 'confirmer-must-equal-own-delegatedBy',
  description: `Record a human-verified succeeded or failed outcome in the payment ledger for a stuck or unknown order payment after human confirmation.
Use when: An order payment is stuck with an unknown outcome or an unconfirmed session older than 25 hours, and a human has verified the actual result in the payment provider dashboard or with provider support.
Don't use when: Reading a payment's current status — use commerce_payments_get instead; refunding a succeeded payment — use commerce_payments_refund instead; capturing or voiding an authorization — use commerce_payments_capture or commerce_payments_void instead. Never infer failure from a timeout or an expired replay window.
Arguments: orderId (1–200 non-blank characters) is the buyer order ID; outcome must be 'succeeded' or 'failed' after provider verification; reason (1–500 non-blank characters) records the verification evidence. Payment scope, paymentId, and amount are loaded from storage, never from input.
Returns: On settlement: { ok: true, payment, refund } (payment is the updated PaymentView; refund is null for intent resolution). On missing payment or non-confirmation: { ok: false, reason, message } (reason: 'order-payment-not-found', 'abandoned', or the confirmation refusal reason). On ledger refusal: { ok: false, error: { code: 'INVALID_REQUEST', message } }.
Side effects: Shows a confirmation card naming order, payment, amount, mode, and outcome with no remembered approval; only after explicit human confirmation does it settle the payment in the ledger and append an audited operator action row. Does not contact the payment provider or move money.
Fails when: Caller lacks commerce.payments.manage authorization (ForbiddenError), input has unknown, blank, or invalid fields or an invalid outcome (ToolInputError), no payment exists for the order in this workspace (reason 'order-payment-not-found'), confirmation is declined or expires, or the run aborts (reason 'abandoned' on abort), or the payment is not eligible for resolution (INVALID_REQUEST).`,
  inputExample: { orderId: 'example-order-id', outcome: 'failed', reason: 'Provider support confirmed the example payment failed.' },
  usageNotes: 'Replace all three example values with the real order ID, verified outcome and supporting evidence. The example outcome is not a default. Never infer failure from a timeout.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['orderId', 'outcome', 'reason'], properties: {
    orderId: { type: 'string', minLength: 1, maxLength: 200 },
    outcome: { type: 'string', enum: ['succeeded', 'failed'] },
    reason: { type: 'string', minLength: 1, maxLength: 500 },
  } },
}];
const derivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([[name, 'mutates-durable-state']]);
const notFound = { ok: false, reason: 'order-payment-not-found', message: 'No payment is recorded for this order in the current shop. Use the buyer’s original order link.' };
interface Ready { target: ResolutionTarget; description: CommerceResolutionApprovalDescription }

function authorizeResolution(required: CommerceResolutionToolsRequired, ctx: ToolExecutionContext): Promise<void> {
  return requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: required.authorize }), workspaceId: required.workspaceId,
    principalId: ctx.principal.id, permission }, { entityType: 'payment' });
}

/** Validate and authorize before looking up the stored payment; no effects occur in preparation. */
async function prepareResolution(required: CommerceResolutionToolsRequired, ctx: ToolExecutionContext): Promise<Ready | null> {
  await authorizeResolution(required, ctx);
  const input = strictInput({ input: ctx.input, allowed: ['orderId', 'outcome', 'reason'] });
  const orderId = requiredText({ input, key: 'orderId' }, { max: 200 });
  const reason = requiredText({ input, key: 'reason' }, { max: 500 });
  const outcome = input.outcome;
  if (outcome !== 'succeeded' && outcome !== 'failed') throw new ToolInputError({ message: 'outcome must be succeeded or failed after verification with the payment provider' });
  const target = await required.targetFor({ orderId });
  if (!target || target.scope.workspaceId !== required.workspaceId) return null;
  return { target, description: { orderId, paymentId: target.paymentId, amount: target.amount, mode: target.scope.mode, outcome, reason } };
}

/** Exposes audited resolution behind the existing approval lifecycle, with no remembered approval.
 * Input and actor snapshots are owned by core. Permission is checked again after the human wait.
 * @complexity O(1) target reads and one existing writer transaction; no provider HTTP. */
export function buildCommerceResolutionRegistrations(required: CommerceResolutionToolsRequired, _optional: Record<string, never> = {}): ToolRegistration[] {
  const handler = createApprovalHandler<Ready | null, CommerceResolutionApprovalDescription | null>({
    prepare: ({ ctx }) => prepareResolution(required, ctx),
    describe: ({ prepared }) => ({ ask: prepared !== null, description: prepared?.description ?? null }),
    // A missing target skips the card and returns notFound in run, as in the money tools.
    askHuman: ({ ctx, description }, options) => required.askHuman({ ctx, description: description as CommerceResolutionApprovalDescription }, options),
    run: async ({ ctx, prepared, confirmer }) => {
      if (!prepared) return notFound;
      await authorizeResolution(required, ctx);
      if (ctx.signal.aborted) return { ok: false, reason: 'abandoned', message: 'The run ended before payment resolution. Nothing was changed.' };
      const { outcome, reason } = prepared.description;
      return required.operator.resolveUnknown({ scope: prepared.target.scope, paymentId: prepared.target.paymentId, outcome, actor: confirmer.id, reason });
    },
    notConfirmed: ({ reason }) => ({ ok: false, reason, message: `Payment resolution was ${reason}. Nothing was changed; wait for a new explicit request before retrying.` }),
  });
  return buildDomainRegistrations({ domain: 'commerce-resolution', catalogModule: 'commerce/payments/tools/resolve-unknown.ts',
    catalog: indexCatalogById({ catalog: commerceResolutionToolCatalog }), derivedRisk, handlers: { [name]: handler } });
}
