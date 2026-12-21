/**
 * @file The model-facing catalog of the payments agent tools (lot L7) and this layer's own risk
 * classification of them.
 *
 * Two read tools (a payment's view, the registered providers) and three money-moving tools
 * (`refund`, `capture`, `void`). The money tools carry `confirmer-must-equal-own-delegatedBy`, so
 * the registration kit refuses to wire them unless their handler asks a human through the host's
 * confirmation transport; nothing in a tool input can approve a money movement.
 *
 * Every schema is strict (`additionalProperties: false`): a field the model invents is refused, not
 * ignored, so it can never believe an option it made up was applied.
 */
import type { AgentToolDefinition, AgentToolSideEffect } from "@jini-ai/core";

export const PAYMENTS_TOOLS_DOMAIN = "commerce-payments";
export const PAYMENTS_TOOLS_CATALOG_MODULE = "packages/commerce/src/payments/tools/catalog.ts";

export const PAYMENTS_TOOL_IDS = {
  get: "commerce_payments_get",
  listProviders: "commerce_payments_list_providers",
  refund: "commerce_payments_refund",
  capture: "commerce_payments_capture",
  void: "commerce_payments_void",
} as const;

/** The two permissions the tools check; a host maps them onto its own role model. */
export interface PaymentsToolPermissions {
  /** Read a payment or the provider list. */
  readonly read: string;
  /** Refund, capture or void (each still needs a human yes). */
  readonly manage: string;
}

export const DEFAULT_PAYMENTS_TOOL_PERMISSIONS: PaymentsToolPermissions = {
  read: "commerce.payments.read",
  manage: "commerce.payments.manage",
};

/** Upper bounds the handlers enforce too (`input.ts`); the schema only advises the model. */
import { MAX_ID_LENGTH } from "../../core/tool-input.js";
export { MAX_ID_LENGTH } from "../../core/tool-input.js";
export const MAX_REASON_LENGTH = 500;

const PAYMENT_ID = { type: "string", minLength: 1, maxLength: MAX_ID_LENGTH, description: "The payment id, as commerce_payments_get returns it." } as const;
const AMOUNT = {
  type: "object",
  additionalProperties: false,
  required: ["minorUnits", "currency"],
  description: "The exact amount, in the payment's currency.",
  properties: {
    minorUnits: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Whole minor units (cents for USD, yen for JPY). Never a decimal." },
    currency: { type: "string", pattern: "^[A-Z]{3}$", description: "Uppercase ISO-4217 code, e.g. USD." },
  },
} as const;
const IDEMPOTENCY_KEY = {
  type: "string", minLength: 1, maxLength: MAX_ID_LENGTH,
  description: "Optional. Pass the key an earlier call returned to retry that exact request safely; omit it for a new request and one is generated.",
} as const;
const REASON = { type: "string", minLength: 1, maxLength: MAX_REASON_LENGTH, description: "Optional note recorded with the refund." } as const;

function strict(properties: Readonly<Record<string, unknown>>, required: readonly string[]): Readonly<Record<string, unknown>> {
  return { type: "object", additionalProperties: false, required, properties };
}

const EXAMPLE_PAYMENT_ID = "example-payment-id";
const PAYMENT_NOTES = "Replace the fictional payment ID with the actual ID for the intended payment in this account.";
const PAYMENT_AMOUNT_NOTES = `${PAYMENT_NOTES} Replace the sample amount with the exact amount the operator requested, in the payment's currency and in whole minor units.`;

/**
 * Builds the catalog with the host's permission names.
 * @param optional.permissions - Permission names; defaults to {@link DEFAULT_PAYMENTS_TOOL_PERMISSIONS}.
 * @returns Five definitions with fixed ids, schemas and risk.
 * @example paymentsToolCatalog({}, { permissions: { read: "shop.read", manage: "shop.money" } });
 */
export function paymentsToolCatalog(
  _required: Record<string, never> = {},
  { permissions = DEFAULT_PAYMENTS_TOOL_PERMISSIONS }: { permissions?: PaymentsToolPermissions } = {}
): AgentToolDefinition[] {
  const read = { permission: permissions.read };
  const manage = { permission: permissions.manage };
  return [...paymentReadTools(read), ...paymentManagementTools(manage)];
}

function paymentReadTools(read: { permission: string }): AgentToolDefinition[] {
  return [
    {
      name: PAYMENTS_TOOL_IDS.get,
      purpose: "Read one payment's status, amounts, reference, and next action in the current account.",
      description: `Read one payment's status, amounts, reference, and next action in the run's bound payment account.
Use when: You have a paymentId and need to inspect its status, currency, captured/refunded/held/disputed amounts, reference, or next action before refunding, capturing, or voiding it.
Don't use when: You want to see which payment providers and capabilities are registered — use commerce_payments_list_providers instead; or you want to move money — use commerce_payments_refund, commerce_payments_capture, or commerce_payments_void instead.
Arguments: Required paymentId (1 to 200 characters, non-blank) belonging to the run's bound payment account; no extra properties are accepted.
Returns: { ok: true, payment } with id, scope, status, amount, captured, refunded, refundHeld, disputed, reference, and next, or { ok: false, reason: "no-payment-scope" | "payment-not-found", message }.
Side effects: None; read-only and reveals no provider credentials.
Fails when: Input is invalid or has extra keys (ToolInputError), or the caller lacks the configured read permission (default commerce.payments.read, ForbiddenError); missing scope or unknown payment returns ok:false with reason "no-payment-scope" or "payment-not-found".
Keywords: payment status, inspect transaction, payment details. Examples: "Check the status and amount of this payment." / "How much of this payment has been captured or refunded?"`,
      sideEffects: "none", authorization: read, inputSchema: strict({ paymentId: PAYMENT_ID }, ["paymentId"]),
      inputExample: { paymentId: EXAMPLE_PAYMENT_ID }, usageNotes: PAYMENT_NOTES,
    },
    {
      name: PAYMENTS_TOOL_IDS.listProviders,
      purpose: "List registered payment providers and their supported refund and capture capabilities.",
      description: `List registered payment providers and their refund and capture modes.
Use when: You need to check which payment providers are registered and whether they advertise manual capture or full or partial refunds.
Don't use when: You want to inspect a specific payment record — use commerce_payments_get instead.
Arguments: Takes no arguments; omit input or pass an empty object {}.
Returns: { ok: true, providers } listing id, displayName, refunds, and capture for each provider, or { ok: false, reason: "no-payment-scope", message }.
Side effects: None; read-only and reveals no credentials or account secrets.
Fails when: Any unexpected argument is supplied (ToolInputError), or the caller lacks the configured read permission (default commerce.payments.read, ForbiddenError); missing payment scope returns ok:false with reason "no-payment-scope".
Keywords: payment providers, gateway capabilities, refund support. Examples: "Which payment providers are available here?" / "Does our payment provider support partial refunds or manual capture?"`,
      sideEffects: "none", authorization: read, inputSchema: strict({}, []),
      inputExample: {},
    },
  ];
}

function paymentManagementTools(manage: { permission: string }): AgentToolDefinition[] {
  const human = "confirmer-must-equal-own-delegatedBy" as const;
  return [
    {
      name: PAYMENTS_TOOL_IDS.refund,
      purpose: "Refund money from funds already captured for a payment back to the payer after human confirmation.",
      description: `Refund money from funds already captured for a payment back to the payer after explicit human confirmation.
Use when: An operator asks to issue a full or partial refund on an already-captured payment in the run's bound payment account.
Don't use when: The payment is only authorized and not yet captured — use commerce_payments_void instead; or you need to check the payment's currency and captured amount first — use commerce_payments_get instead.
Arguments: Required paymentId and amount ({ minorUnits: integer >= 1, currency: 3-letter uppercase ISO-4217 code matching the payment }); optional reason (max 500 chars) and optional idempotencyKey to safely retry an earlier refund request.
Returns: { ok: true, operation: "refund", replayed, idempotencyKey, payment, refund } on success; or { ok: false, reason, message } where reason is "no-payment-scope", "payment-not-found", "currency-mismatch", "declined", "expired", "abandoned", or "payment-error" (with error.code and idempotencyKey).
Side effects: Irreversible money movement — shows a human confirmation card (never remembered), mints a single-use grant on approval, writes ledger rows, and calls the provider to refund the payer; nothing moves if declined, expired, or abandoned.
Fails when: Input or amount is invalid (ToolInputError), the caller lacks the configured manage permission (default commerce.payments.manage, ForbiddenError), human confirmation is not granted (reason: "declined" | "expired" | "abandoned"), scope/payment/currency checks fail ("no-payment-scope" | "payment-not-found" | "currency-mismatch"), or the provider rejects the refund (reason: "payment-error" with error.code such as CAPABILITY_UNSUPPORTED, CURRENCY_UNSUPPORTED, INVALID_REQUEST, DECLINED, TRANSPORT_ERROR, PROVIDER_ERROR, IDEMPOTENCY_CONFLICT, RISK_DENIED, NO_CREDENTIALS_CONFIGURED, PROVIDER_NOT_REGISTERED, or GRANT_INVALID).
Keywords: refund payment, return money, partial refund. Examples: "Refund $12.00 on this customer's payment." / "Issue a full refund for this order payment."`,
      sideEffects: "mutates-durable-state", authorization: manage, actorClassRule: human,
      inputSchema: strict({ paymentId: PAYMENT_ID, amount: AMOUNT, reason: REASON, idempotencyKey: IDEMPOTENCY_KEY }, ["paymentId", "amount"]),
      inputExample: { paymentId: EXAMPLE_PAYMENT_ID, amount: { minorUnits: 1200, currency: "USD" } }, usageNotes: PAYMENT_AMOUNT_NOTES,
    },
    {
      name: PAYMENTS_TOOL_IDS.capture,
      purpose: "Capture funds from an authorized manual-capture payment after human confirmation.",
      description: `Capture (collect) funds from an authorized manual-capture payment up to the authorized amount after explicit human confirmation.
Use when: A payment was authorized with manual capture and an operator asks to collect the authorized funds.
Don't use when: You want to release an uncaptured authorization without charging the payer — use commerce_payments_void instead; or you want to return already-collected money — use commerce_payments_refund instead; or you need to check the authorized amount first — use commerce_payments_get instead.
Arguments: Required paymentId and amount ({ minorUnits: integer >= 1, currency: 3-letter uppercase ISO-4217 code matching the payment }); optional idempotencyKey to safely retry an earlier capture request.
Returns: { ok: true, operation: "capture", replayed, idempotencyKey, payment } on success; or { ok: false, reason, message } where reason is "no-payment-scope", "payment-not-found", "currency-mismatch", "declined", "expired", "abandoned", or "payment-error" (with error.code, idempotencyKey, and optional payment).
Side effects: Irreversible money movement — shows a human confirmation card (never remembered), mints a single-use grant on approval, writes ledger rows, and calls the provider to capture funds; nothing moves if declined, expired, or abandoned.
Fails when: Input or amount is invalid (ToolInputError), the caller lacks the configured manage permission (default commerce.payments.manage, ForbiddenError), human confirmation is not granted (reason: "declined" | "expired" | "abandoned"), scope/payment/currency checks fail ("no-payment-scope" | "payment-not-found" | "currency-mismatch"), or the provider rejects the capture (reason: "payment-error" with error.code such as CAPABILITY_UNSUPPORTED, CURRENCY_UNSUPPORTED, INVALID_REQUEST, DECLINED, TRANSPORT_ERROR, PROVIDER_ERROR, IDEMPOTENCY_CONFLICT, RISK_DENIED, NO_CREDENTIALS_CONFIGURED, PROVIDER_NOT_REGISTERED, or GRANT_INVALID).
Keywords: capture payment, collect funds, settle authorization. Examples: "Capture the authorized payment for this order." / "Collect $12.00 from this held payment authorization."`,
      sideEffects: "mutates-durable-state", authorization: manage, actorClassRule: human,
      inputSchema: strict({ paymentId: PAYMENT_ID, amount: AMOUNT, idempotencyKey: IDEMPOTENCY_KEY }, ["paymentId", "amount"]),
      inputExample: { paymentId: EXAMPLE_PAYMENT_ID, amount: { minorUnits: 1200, currency: "USD" } }, usageNotes: PAYMENT_AMOUNT_NOTES,
    },
    {
      name: PAYMENTS_TOOL_IDS.void,
      purpose: "Void an uncaptured payment authorization after human confirmation.",
      description: `Void (release) an uncaptured payment authorization so the payer is never charged, after explicit human confirmation.
Use when: An operator wants to cancel a held, uncaptured authorization and release the entire authorized amount.
Don't use when: The payment has already been captured — use commerce_payments_refund instead; or you want to collect the authorized funds — use commerce_payments_capture instead; or you need to check whether the payment is still uncaptured — use commerce_payments_get instead.
Arguments: Required paymentId; optional idempotencyKey to safely retry an earlier void request (no amount argument is accepted because void releases the full authorization).
Returns: { ok: true, operation: "void", replayed, idempotencyKey, payment } on success; or { ok: false, reason, message } where reason is "no-payment-scope", "payment-not-found", "declined", "expired", "abandoned", or "payment-error" (with error.code, idempotencyKey, and optional payment).
Side effects: Irreversible authorization release — shows a human confirmation card (never remembered), mints a single-use grant on approval, writes ledger rows, and calls the provider to void the hold; nothing changes if declined, expired, or abandoned.
Fails when: Input is invalid or has extra keys (ToolInputError), the caller lacks the configured manage permission (default commerce.payments.manage, ForbiddenError), human confirmation is not granted (reason: "declined" | "expired" | "abandoned"), scope or payment lookup fails ("no-payment-scope" | "payment-not-found"), or the provider rejects the void (reason: "payment-error" with error.code such as CAPABILITY_UNSUPPORTED, INVALID_REQUEST, DECLINED, TRANSPORT_ERROR, PROVIDER_ERROR, IDEMPOTENCY_CONFLICT, RISK_DENIED, NO_CREDENTIALS_CONFIGURED, PROVIDER_NOT_REGISTERED, or GRANT_INVALID).
Keywords: void payment, release authorization, cancel hold. Examples: "Void this uncaptured payment authorization." / "Cancel the card hold so the customer is not charged."`,
      sideEffects: "mutates-durable-state", authorization: manage, actorClassRule: human,
      inputSchema: strict({ paymentId: PAYMENT_ID, idempotencyKey: IDEMPOTENCY_KEY }, ["paymentId"]),
      inputExample: { paymentId: EXAMPLE_PAYMENT_ID }, usageNotes: PAYMENT_NOTES,
    },
  ];
}

/**
 * Independently derived from what each handler calls (`read-tools.ts`, `money-tools.ts`).
 *
 * Core's side-effect vocabulary has no money member, so a money movement is classified as the
 * strongest fitting one, `mutates-durable-state` (it writes ledger rows and moves money at the
 * provider). Its irreversibility is carried by the human-confirmation rule and by the approval
 * plan never offering a remembered grant, not by this word.
 */
// Spell out the readonly map because the guard cannot resolve the registration kit's type alias.
export const paymentsToolsDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([
  // PaymentsPort.getPayment: one ledger read.
  [PAYMENTS_TOOL_IDS.get, "none"],
  // PaymentsPort.listProviders: the in-memory provider registry.
  [PAYMENTS_TOOL_IDS.listProviders, "none"],
  // MoneyGrantPort.mint + PaymentsPort.refund / capture / void: ledger writes and a provider call.
  [PAYMENTS_TOOL_IDS.refund, "mutates-durable-state"],
  [PAYMENTS_TOOL_IDS.capture, "mutates-durable-state"],
  [PAYMENTS_TOOL_IDS.void, "mutates-durable-state"],
]);
