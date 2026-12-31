import { equalJitterMs, exponentialBackoffMs, isPausedByAgentSwitch, nowIso } from "@jini-ai/core/primitives";
// Keep transport, signing and persistence behind injected ports: this module owns the
// enqueue/retry/filter state machine, so its decisions can be inspected independently of I/O adapters.
import { IntegrationError } from "../argument-error.js";
import type { Clock, IdGenerator, ISODateTime, JsonObject, UUID } from "@jini-ai/core/primitives";

import type { DeliveryEnvelopeStorePort, WebhookHeaderVocabulary } from "./ports.js";
import type { HttpClientPort } from "@jini-ai/core/primitives";
import type { WebhookDeliveryRepoPort, WebhookSubscriptionRepoPort } from "./ports.js";
import type { WebhookSigner } from "./signing.js";
import type {
  IntegrationId,
  WebhookBeforeDispatchHook,
  WebhookDeliveryRecord,
  WebhookEventEnvelope,
  WebhookSubscriptionRecord,
  WebhookTopic,
} from "./types.js";

// Default eight-attempt budget: dead-letter instead of retrying an endpoint indefinitely.
export const MAX_DELIVERY_ATTEMPTS = 8;

const BASE_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes

const MAX_BACKOFF_STEP_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * attempts is one-based after the failing attempt. Equal jitter stays between half and all of
 * min(6 hours, 5 minutes * 2^(attempts-1)), preventing zero-delay retry herds while staying inside
 * the exponential envelope. For attempts 1..8, the half-step lower bounds are approximately
 * 2.5, 5, 10, 20, 40, 80, 160 and 180 minutes. Inject random for deterministic decisions.
 */
/** Compute equal-jitter backoff capped at six hours; the optional random port controls jitter. */
export function computeBackoffMs(required: { attempts: number }, optional: { random?: (() => number) | undefined } = {}): number {
  const { attempts } = required;
  const { random = Math.random } = optional;
  const exponentialStep = exponentialBackoffMs({ baseMs: BASE_BACKOFF_MS, step: attempts - 1 }, { maxMs: MAX_BACKOFF_STEP_MS });
  return equalJitterMs({ cappedMs: exponentialStep, sample: random() });
}

function addMsToIso(iso: ISODateTime, ms: number): ISODateTime {
  return new Date(Date.parse(iso) + ms).toISOString();
}

export class WebhookDeliveryVetoedError extends IntegrationError {}

// Narrow the source event to JSON-safe data because it becomes a serializable outbound envelope.
export interface WebhookSourceEvent {
  id: UUID;
  name: WebhookTopic;
  workspaceId: UUID;
  occurredAt: ISODateTime;
  payload: JsonObject;
}

export interface EnqueueDeliveryDeps {
  subscriptionRepo: WebhookSubscriptionRepoPort;
  deliveryRepo: WebhookDeliveryRepoPort;
  envelopeStore: DeliveryEnvelopeStorePort;
  idGenerator: IdGenerator;
  clock: Clock;
}

export interface EnqueueDeliveryRequired {
  deps: EnqueueDeliveryDeps;
  input: { event: WebhookSourceEvent };
}

export interface EnqueueDeliveryOptional {}

/** Fan out an event to active matching subscriptions, preserving existing event/subscription deduplication. Durable adapters must enforce uniqueness atomically. */
export async function enqueueDelivery(
  required: EnqueueDeliveryRequired,
  _optional: EnqueueDeliveryOptional = {}
): Promise<{ enqueued: WebhookDeliveryRecord[] }> {
  const { deps, input } = required;
  const { event } = input;

  const matches = await deps.subscriptionRepo.findMatching({
    workspaceId: event.workspaceId,
    topic: event.name,
  });

  const enqueued: WebhookDeliveryRecord[] = [];

  for (const subscription of matches) {
    const duplicate = await isAlreadyEnqueued({
      deliveryRepo: deps.deliveryRepo,
      workspaceId: event.workspaceId,
      subscriptionId: subscription.id,
      eventId: event.id,
    });
    if (duplicate) continue;

    const now = nowIso({ clock: deps.clock });
    const record: WebhookDeliveryRecord = {
      id: deps.idGenerator.newId(),
      workspaceId: event.workspaceId,
      subscriptionId: subscription.id,
      eventId: event.id,
      topic: event.name,
      status: "pending",
      attempts: 0,
      nextAttemptAt: now,
      lastResponseStatus: null,
      lastError: null,
      signedWithVersion: null,
      createdAt: now,
      deliveredAt: null,
      deadAt: null,
    };

    const envelope = publicWebhookEnvelope({ envelope: {
      deliveryId: record.id,
      eventId: event.id,
      topic: event.name,
      workspaceId: event.workspaceId,
      occurredAt: event.occurredAt,
      data: event.payload,
    } });
    // A durable adapter must co-persist the envelope in the same insert as the row, closing the
    // crash gap before the following save. That save remains the real write for memory adapters;
    // for an adapter with co-persistence it only repeats the same envelope harmlessly.
    await deps.deliveryRepo.enqueue({ record }, { envelope });
    await deps.envelopeStore.save({ deliveryId: record.id, envelope });
    enqueued.push(record);
  }

  return { enqueued };
}

/** Consent proof and import provenance are private CMS metadata, never webhook data.
 * Preserve the public form payload and leave the immutable source envelope untouched. O(fields). */
function publicWebhookEnvelope({ envelope }: { envelope: WebhookEventEnvelope }, _options = {}): WebhookEventEnvelope {
  if (envelope.topic !== 'form.submission.received') return envelope;
  // Internal provenance and delivery-mode fields never leave the host.
  const data = { ...envelope.data };
  delete data.analyticsProvenance;
  delete data.deliveryMode;
  return { ...envelope, data };
}

/**
 * The port has no event-specific lookup, so this guard scans prior subscription deliveries:
 * O(matching subscriptions * their delivery history). Production storage needs an atomic unique
 * (workspaceId, subscriptionId, eventId) constraint; a check-before-insert scan alone cannot
 * prevent simultaneous outbox redeliveries from double-enqueuing.
 */
async function isAlreadyEnqueued(params: {
  deliveryRepo: WebhookDeliveryRepoPort;
  workspaceId: UUID;
  subscriptionId: IntegrationId;
  eventId: UUID;
}): Promise<boolean> {
  const existing = await params.deliveryRepo.listBySubscription({
    workspaceId: params.workspaceId,
    subscriptionId: params.subscriptionId,
    limit: Number.MAX_SAFE_INTEGER,
  });
  return existing.some((delivery) => delivery.eventId === params.eventId);
}

export interface ProcessDueDeliveriesDeps {
  deliveryRepo: WebhookDeliveryRepoPort;
  subscriptionRepo: WebhookSubscriptionRepoPort;
  envelopeStore: DeliveryEnvelopeStorePort;
  httpClient: HttpClientPort;
  signer: WebhookSigner;
  headers: WebhookHeaderVocabulary;
  clock: Clock;
}

export interface ProcessDueDeliveriesRequired {
  deps: ProcessDueDeliveriesDeps;
}

export interface ProcessDueDeliveriesOptional {
  batchSize?: number;
  hooks?: readonly WebhookBeforeDispatchHook[];
  /** Socket idle budget per request. A receiver that keeps trickling bytes never trips it. */
  requestTimeoutMs?: number;
  /** Whole-request budget (DNS, connect, body) per delivery; default {@link DEFAULT_WEBHOOK_REQUEST_TOTAL_DEADLINE_MS}. */
  requestTotalDeadlineMs?: number;
  /** Claim lease; default batchSize x requestTotalDeadlineMs + {@link WEBHOOK_CLAIM_LEASE_MARGIN_MS}. */
  claimLeaseMs?: number;
  /** Host shutdown: aborts the in-flight request and releases the batch's unattempted claims. */
  signal?: AbortSignal;
  maxAttempts?: number;
  random?: (() => number) | undefined;
  /**
   * The host's agent switch. While it returns false, deliveries for agent-created subscriptions
   * are held (handed back to `pending`, attempts untouched; nothing is failed or deleted) and go
   * out once it returns true again. Person-created subscriptions are never held. Omitted: no hold.
   * Requires a delivery repo with `releaseClaim`; without one the run is refused before claiming.
   */
  isAgentEnabled?: () => boolean | Promise<boolean>;
  /** How long a held delivery waits before it is looked at again; default {@link AGENT_PAUSE_RECHECK_MS}. */
  agentPauseRecheckMs?: number;
}

/**
 * Held rows are pushed this far ahead so they do not take every claim slot from person-created
 * deliveries on each tick; resuming delivers them within this window.
 */
export const AGENT_PAUSE_RECHECK_MS = 60_000;

/**
 * The idle timeout alone lets one receiver that trickles a byte at a time hold the single-flight
 * worker, and every other subscription's delivery, indefinitely. 30 s bounds each delivery.
 */
export const DEFAULT_WEBHOOK_REQUEST_TOTAL_DEADLINE_MS = 30_000;

/** Slack for hooks, signing and storage writes on top of the batch's request deadlines. */
export const WEBHOOK_CLAIM_LEASE_MARGIN_MS = 60_000;

export interface ProcessDueDeliveriesResult {
  processed: number;
  delivered: number;
  failed: number;
  dead: number;
  /** Deliveries held by the agent switch this tick; present only when non-zero. */
  paused?: number;
}

// Throwing/rejecting redaction hooks and explicit vetoes fail this attempt before signing/sending;
// an unfiltered envelope must never fall through. Retry with normal backoff, then dead-letter.
/** Claim and process a bounded batch; hooks fail closed and unsuccessful attempts back off or dead-letter. */
export async function processDueDeliveries(
  required: ProcessDueDeliveriesRequired,
  optional: ProcessDueDeliveriesOptional = {}
): Promise<ProcessDueDeliveriesResult> {
  const { deliveryRepo, subscriptionRepo, envelopeStore, httpClient, signer, clock, headers } = required.deps;
  const { batchSize, hooks, request, claimLeaseMs, signal, maxAttempts, random } = resolveProcessDueDeliveriesOptions(optional);

  assertPauseCanReleaseClaims({ optional, deliveryRepo });
  const result: ProcessDueDeliveriesResult = { processed: 0, delivered: 0, failed: 0, dead: 0 };
  if (signal?.aborted) return result;
  const claimedAt = nowIso({ clock });
  // The lease makes a batch abandoned mid-flight (crash, or a shutdown that outlived its grace)
  // reclaimable instead of stranding its rows in `delivering`; it covers the whole batch's deadlines.
  const claimed = await deliveryRepo.claimPending({ batchSize, nowIso: claimedAt }, { claimLeaseMs });
  result.processed = claimed.length;

  const hold = await agentHoldFor({ optional, subscriptionRepo, deliveryRepo, claimedAt });
  for (const [index, row] of claimed.entries()) {
    if (signal?.aborted) {
      await releaseClaims(claimed.slice(index), { deliveryRepo, nextAttemptAt: claimedAt });
      break;
    }
    if (hold && (await hold(row))) {
      result.paused = (result.paused ?? 0) + 1;
      continue;
    }
    const outcome = await attemptOneDelivery(row, {
      subscriptionRepo,
      envelopeStore,
      httpClient,
      signer,
      headers,
      clock,
      hooks,
      request,
    });

    const disposition = await recordDeliveryOutcome(row, outcome, { deliveryRepo, clock, maxAttempts, random });
    result[disposition] += 1;
  }

  return result;
}

/** Per-request bounds every delivery attempt sends; `signal` only when the host supplied one. */
interface DeliveryRequestBounds {
  timeoutMs: number;
  totalDeadlineMs: number;
  signal?: AbortSignal;
}

interface ResolvedProcessDueDeliveriesOptions {
  batchSize: number;
  hooks: readonly WebhookBeforeDispatchHook[];
  request: DeliveryRequestBounds;
  claimLeaseMs: number;
  signal?: AbortSignal | undefined;
  maxAttempts: number;
  random?: (() => number) | undefined;
}

function resolveProcessDueDeliveriesOptions(
  optional: ProcessDueDeliveriesOptional
): ResolvedProcessDueDeliveriesOptions {
  const {
    batchSize = 20,
    hooks = [],
    requestTimeoutMs = 10_000,
    requestTotalDeadlineMs = DEFAULT_WEBHOOK_REQUEST_TOTAL_DEADLINE_MS,
    signal,
    maxAttempts = MAX_DELIVERY_ATTEMPTS,
    random,
  } = optional;
  const claimLeaseMs = optional.claimLeaseMs ?? batchSize * requestTotalDeadlineMs + WEBHOOK_CLAIM_LEASE_MARGIN_MS;
  const request = { timeoutMs: requestTimeoutMs, totalDeadlineMs: requestTotalDeadlineMs, ...(signal ? { signal } : {}) };
  return { batchSize, hooks, request, claimLeaseMs, signal, maxAttempts, random };
}

/**
 * Fails fast, before any row is claimed, when the agent switch is wired to a delivery repo that
 * cannot hand claims back. Claiming charges an attempt and leases the row; a held row that cannot
 * be released would keep that charge and sit leased every tick the switch stays off, so pausing
 * would silently burn attempts. Refusing the run makes the mis-wiring visible to the host instead.
 */
function assertPauseCanReleaseClaims(required: {
  optional: ProcessDueDeliveriesOptional;
  deliveryRepo: WebhookDeliveryRepoPort;
}): void {
  if (required.optional.isAgentEnabled && !required.deliveryRepo.releaseClaim) {
    throw new Error("The agent pause policy needs a delivery repo with releaseClaim; no deliveries were claimed.");
  }
}

/**
 * The per-row hold check for this tick, or null when no switch is wired or the agent is on (the
 * switch is read once per tick). A held row goes back through `releaseClaim` (guaranteed present by
 * `assertPauseCanReleaseClaims`) so its attempt is not counted.
 */
async function agentHoldFor(required: {
  optional: ProcessDueDeliveriesOptional;
  subscriptionRepo: WebhookSubscriptionRepoPort;
  deliveryRepo: WebhookDeliveryRepoPort;
  claimedAt: ISODateTime;
}): Promise<((row: WebhookDeliveryRecord) => Promise<boolean>) | null> {
  const { optional, subscriptionRepo, deliveryRepo, claimedAt } = required;
  if (!optional.isAgentEnabled || (await optional.isAgentEnabled())) return null;
  const nextAttemptAt = addMsToIso(claimedAt, optional.agentPauseRecheckMs ?? AGENT_PAUSE_RECHECK_MS);
  return async (row) => {
    const subscription = await subscriptionRepo.findById({ workspaceId: row.workspaceId, id: row.subscriptionId });
    if (!subscription || !isPausedByAgentSwitch({ creatorKind: subscription.createdByKind, agentEnabled: false })) return false;
    await releaseClaims([row], { deliveryRepo, nextAttemptAt });
    return true;
  };
}

/**
 * Cancelled before these rows were attempted: hand them straight back (attempts restored, due at
 * once) so a restart delivers them without waiting out the lease. A repo without `releaseClaim`
 * leaves them to the lease.
 */
async function releaseClaims(
  rows: readonly WebhookDeliveryRecord[],
  deps: { deliveryRepo: WebhookDeliveryRepoPort; nextAttemptAt: ISODateTime }
): Promise<void> {
  const { deliveryRepo, nextAttemptAt } = deps;
  if (!deliveryRepo.releaseClaim) return;
  for (const row of rows) {
    await deliveryRepo.releaseClaim({ workspaceId: row.workspaceId, id: row.id, claimedAttempts: row.attempts, nextAttemptAt });
  }
}

type DeliveryDisposition = "delivered" | "failed" | "dead";

async function recordDeliveryOutcome(
  row: WebhookDeliveryRecord,
  outcome: DeliveryAttemptOutcome,
  deps: { deliveryRepo: WebhookDeliveryRepoPort; clock: Clock; maxAttempts: number; random?: (() => number) | undefined }
): Promise<DeliveryDisposition> {
  if (outcome.ok) {
    await deps.deliveryRepo.markDelivered({
      workspaceId: row.workspaceId,
      id: row.id,
      responseStatus: outcome.responseStatus,
      deliveredAtIso: nowIso({ clock: deps.clock }),
    }, { claimedAttempts: row.attempts });
    return "delivered";
  }

  const isExhausted = row.attempts >= deps.maxAttempts;
  const nextStatus = isExhausted ? "dead" : "failed";
  const failedAtIso = nowIso({ clock: deps.clock });
  const nextAttemptAt = isExhausted
    ? failedAtIso
    : addMsToIso(failedAtIso, computeBackoffMs({ attempts: row.attempts }, { random: deps.random }));

  await deps.deliveryRepo.markFailed({
    workspaceId: row.workspaceId,
    id: row.id,
    error: outcome.error,
    responseStatus: outcome.responseStatus,
    nextStatus,
    nextAttemptAt,
  }, { claimedAttempts: row.attempts, ...(isExhausted ? { deadAtIso: failedAtIso } : {}) });

  return nextStatus;
}

type DeliveryAttemptOutcome =
  | { ok: true; responseStatus: number }
  | { ok: false; error: string; responseStatus: number | null };

type DeliveryAttemptDeps = {
  subscriptionRepo: WebhookSubscriptionRepoPort;
  envelopeStore: DeliveryEnvelopeStorePort;
  httpClient: HttpClientPort;
  signer: WebhookSigner;
  headers: WebhookHeaderVocabulary;
  hooks: readonly WebhookBeforeDispatchHook[];
  request: DeliveryRequestBounds;
  clock: Clock;
};


/** Sign the envelope for the subscription, POST it, and map the response to an attempt outcome. */
async function postSignedDelivery(
  { row, subscription, envelope, deps }: {
    row: WebhookDeliveryRecord; subscription: WebhookSubscriptionRecord; envelope: WebhookEventEnvelope; deps: DeliveryAttemptDeps;
  },
): Promise<DeliveryAttemptOutcome> {
  const rawBody = JSON.stringify(envelope);
  const timestampSeconds = Math.floor(Date.parse(nowIso({ clock: deps.clock })) / 1000);
  const signatureHeader = await deps.signer.signForSubscription({
    subscription,
    rawBody,
    timestampSeconds,
  });

  const response = await deps.httpClient.send({ request: {
    method: "POST",
    url: subscription.targetUrl,
    headers: {
      "content-type": "application/json",
      [deps.headers.signature]: signatureHeader,
      [deps.headers.deliveryId]: row.id,
      [deps.headers.eventId]: row.eventId,
    },
    ...deps.request,
    body: rawBody,
  } });

  if (response.status >= 200 && response.status < 300) {
    return { ok: true, responseStatus: response.status };
  }
  return {
    ok: false,
    error: `non-2xx response: ${response.status}`,
    responseStatus: response.status,
  };
}

// Missing/inactive subscriptions, missing envelopes, hook failures, transport failures and
// non-2xx responses all use one failed-attempt outcome so retry/dead-letter policy cannot drift.
async function attemptOneDelivery(
  row: WebhookDeliveryRecord,
  deps: DeliveryAttemptDeps
): Promise<DeliveryAttemptOutcome> {
  try {
    const subscription = await deps.subscriptionRepo.findById({
      workspaceId: row.workspaceId,
      id: row.subscriptionId,
    });
    if (!subscription) {
      return { ok: false, error: `subscription '${row.subscriptionId}' was not found`, responseStatus: null };
    }
    if (subscription.status !== "active") {
      return {
        ok: false,
        error: `subscription '${row.subscriptionId}' is '${subscription.status}', not active`,
        responseStatus: null,
      };
    }

    const storedEnvelope = await deps.envelopeStore.find({ deliveryId: row.id });
    if (!storedEnvelope) {
      return { ok: false, error: `no envelope recorded for delivery '${row.id}'`, responseStatus: null };
    }
    // Older queued events and hooks also pass this boundary before signing/sending.
    const envelope = publicWebhookEnvelope({ envelope: await runBeforeDispatchHooks(deps.hooks, { subscription, envelope: storedEnvelope }) });

    return await postSignedDelivery({ row, subscription, envelope, deps });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown webhook delivery error";
    return { ok: false, error: message, responseStatus: null };
  }
}

/**
 * Thread replacements through lower-priority-first hooks. A veto throws, as does a failing hook;
 * the delivery port has no separate veto terminal state, so both follow normal retry -> dead.
 */
async function runBeforeDispatchHooks(
  hooks: readonly WebhookBeforeDispatchHook[],
  input: { subscription: WebhookSubscriptionRecord; envelope: WebhookEventEnvelope }
): Promise<WebhookEventEnvelope> {
  const ordered = [...hooks].sort((a, b) => a.priority - b.priority);
  let envelope = input.envelope;

  for (const hook of ordered) {
    const result = await hook.handle({ subscription: input.subscription, envelope });
    if (!result.send) {
      throw new WebhookDeliveryVetoedError({ message: `webhooks.beforeDispatch hook vetoed delivery for subscription '${input.subscription.id}'` });
    }
    if (result.envelope) envelope = result.envelope;
  }

  return envelope;
}
