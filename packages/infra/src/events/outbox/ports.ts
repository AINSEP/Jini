/**
 * Retry policy for one event, chosen by the host per event name. Events with no policy keep the
 * default six attempts and 15s..30min equal-jitter backoff. `error` is whatever failed the attempt
 * (a publish failure, or a storage failure recording a delivery). A policy that throws, or returns an
 * invalid cap or delay, is reported and the row falls back to the default policy (see worker.ts).
 */
export interface OutboxRetryPolicy {
  /** Positive integer cap; a failed attempt at or past it is terminal. */
  readonly maxAttempts: number;
  /** Finite, nonnegative delay before the next attempt. */
  backoffMs(required: { attempts: number; random: () => number; error: unknown }): number;
  /** `false` makes this failure terminal at once; absent means every failure is retryable. */
  retryable?(required: { error: unknown }): boolean;
  /** The values this event's failures may store in `lastError`; absent means the class label only. */
  readonly failureCodes?: OutboxFailureCodes;
}
/**
 * A closed list of failure codes for one event. `lastError` is a persisted field a status view
 * reads back, so the worker stores `codeOf(...)` only when the result is in `codes`: a code is
 * approved by listing, never by shape, because a thrown value's own `code` is caller text and could
 * be a secret. Anything else (no result, a result not on the list, a throw, which is reported) stores
 * the class label, exactly as an event with no list does.
 */
export interface OutboxFailureCodes {
  readonly codes: readonly string[];
  codeOf(required: { error: unknown }): string | undefined;
}
import type { OutboxRecord as CoreOutboxRecord } from "@jini-ai/core/contracts/events";
import type { Clock, Logger } from '@jini-ai/core/primitives';
import type { EventEnvelope, OutboxRetryPolicyResolver } from '@jini-ai/core/contracts/site/events-outbox';
export type { EventEnvelope, OutboxRetryPolicyResolver } from '@jini-ai/core/contracts/site/events-outbox';
/** Shared row data; worker-specific event/error types and claim receipt remain on this port.
 * Attempts are one-based and incremented atomically by claimPending. */
export interface OutboxRecord<Event extends EventEnvelope = EventEnvelope> extends Readonly<Omit<CoreOutboxRecord, 'event' | 'lastError'>> {
  readonly event: Event;
  readonly lastError?: string;
  /** Optional fencing receipt supplied and checked by capable host adapters. */
  readonly claimToken?: string;
}
export interface OutboxClaim { id: string; claimToken?: string }
export interface OutboxPort<Event extends EventEnvelope = EventEnvelope> {
  /**
   * Optional cheap read for `checkOutboxDue`: the earliest time `claimPending` would return a row
   * (a pending row's next attempt or a processing lease's expiry), or null when none is waiting.
   */
  nextDueAt?(required: Empty): Promise<string | null>;
  enqueue(required: { event: Event }): Promise<void>;
  /**
   * Atomically claim due pending rows and expired processing leases, excluding terminal rows.
   * Increment attempts and persist nowIso + claimLeaseMs before returning detached row copies.
   */
  claimPending(required: { batchSize: number; nowIso: string; claimLeaseMs: number }): Promise<readonly OutboxRecord<Event>[]>;
  /** If a claimToken is present, stale outcomes must not overwrite a newer claim. */
  markDelivered(required: OutboxClaim): Promise<void>;
  /** If a claimToken is present, stale outcomes must not overwrite a newer claim. */
  markFailed(required: OutboxClaim & { error: string; nextAttemptAt: string; nextStatus: 'pending' | 'failed' }): Promise<void>;
}
export interface EventPublisher<Event extends EventEnvelope = EventEnvelope> {
  publish(required: { event: Event }): Promise<void>;
}

/** One handler's run of one event: the unit a redelivery must not repeat. */
export interface ProcessedEventKey { readonly eventId: string; readonly handlerId: string }
/**
 * Idempotency policy. Outbox delivery is at least once (see `processOutbox`): a lease expiry, a
 * timed-out handler or a crash between the effect and `markDelivered` republishes the same event.
 * A subscriber whose effect must not repeat is wrapped with `withProcessedEventGuard`, keyed by the
 * event's own `id` and a stable `handlerId` chosen by the host, so a redelivery runs each handler at
 * most once after it has succeeded. Jini ships only the in-memory adapter: a durable store is the
 * host's job, because the record must live in the host's database (ideally the same transaction
 * as the handler's own writes) and Jini owns no schema.
 */
export interface ProcessedEventStore {
  /** Atomically record the key if absent; true only for the first claimer, false for every later one. */
  claim(required: ProcessedEventKey): Promise<boolean>;
  /** Forget a claim whose handler failed, so the outbox's retry of the same event can run it again. */
  release(required: ProcessedEventKey): Promise<void>;
}

/** The identity an outbox subscriber's key is derived from; every field is fixed across retries. */
export interface OutboxSubscribedEvent { readonly id: string; readonly name: string; readonly workspaceId: string }
/** What an outbox subscriber receives: the event and its stable `[workspaceId, event.id, handlerId]` key. */
export type OutboxSubscriberHandler<Event extends OutboxSubscribedEvent> =
  (required: { event: Event; idempotencyKey: string }, optional?: Empty) => Promise<void>;
/**
 * Host-injected completion record for one subscriber's run of one event. It runs `effect` unless
 * `key` is already recorded, and records the key only together with the effect: a transactional
 * subscriber commits both in one transaction; an external effect hands the key to a provider or
 * ledger that dedupes it. A claim with no atomic effect and no recoverable lease is not a completion
 * record. Where the provider cannot dedupe after process loss, delivery stays at least once.
 */
export type ProcessOnce = (required: { key: string; effect: () => Promise<void> }, optional?: Empty) => Promise<void>;
/** The slice of an event bus an outbox subscription registers on; ordinary listeners are unaffected. */
export interface OutboxSubscriptionBus<Event extends OutboxSubscribedEvent, Unsubscribe> {
  subscribe(required: { eventName: string; handler: (event: Event) => Promise<void> }): Promise<Unsubscribe>;
}

export interface ScheduledTask { cancel(): void }
export interface Scheduler {
  /** Deferred callback, even for delayMs=0. Node adapters should unref their timers. */
  schedule(required: { delayMs: number; callback: () => void }): ScheduledTask;
}

export interface OutboxWorkerArgs<Event extends EventEnvelope = EventEnvelope> {
  outbox: OutboxPort<Event>;
  bus: EventPublisher<Event>;
  clock: Clock;
  scheduler: Scheduler;
  random: () => number;
  logger: Pick<Logger, 'error'>;
}
export interface OutboxWorkerOptions {
  batchSize?: number;
  deliveryTimeoutMs?: number;
  claimLeaseMs?: number;
  retryPolicyForEvent?: OutboxRetryPolicyResolver | undefined;
}

/** Reserved optional object for boundaries with no current options. */
export type Empty = Record<string, never>;
/** The event a fenced row carries, unique per (scope, idempotencyKey). */
export type Intent<E> = { event: E; scope: string; idempotencyKey: string };
/** An intent plus the digest of the request that produced it (see `outboxRequestDigest`).
 * The digest must cover the whole event (including operation and payload) and any other request
 * fields that define the effect. The fenced SQL adapter derives its own digest from the event
 * instead and compares the stored event on replay. */
export type EnqueueIntent<E> = Intent<E> & { requestDigest: string };
/** A matching replay under (scope, idempotencyKey) is existing; a mismatch conflicts. */
export type EnqueueReceipt =
  | { status: 'inserted' | 'existing' }
  | { status: 'conflict'; reason: 'request-digest-mismatch' };
/** Every transition checks identity, scope, token, allowed state and an unexpired lease atomically. */
export type Fence = { id: string; scope: string; claimToken: string; nowIso: string };
/** Detached lease receipt; attempts is one-based and incremented atomically by claimReady. */
export type FencedClaim<E> = Intent<E> & {
  id: string; claimToken: string; leaseExpiresAt: string; attempts: number;
  /** First send still lacking evidence, even when this claim is a later retry. */
  unresolvedAttempt?: number;
};
export type Completion =
  | { status: 'delivered' | 'denied' | 'failed' | 'uncertain' | 'cancelled' }
  | { status: 'pending'; nextAttemptAt: string; retainUncertainty?: true };
/** Existing boolean authority decisions still authorize or deny; a halt can defer instead. */
export type FencedAuthorizationDecision = boolean | { kind: 'defer'; nextAttemptAt: string };
/**
 * Only confirmed-no-effect permits a retry; throws and unrecognized results are uncertain.
 * This is the default. An explicitly idempotent destination can also retry an uncertain result.
 */
export type DispatchResult = {
  kind: 'delivered' | 'permanent-failure' | 'confirmed-no-effect' | 'uncertain';
  evidenceId?: string;
};

export type FencedOutboxStatus = Completion['status'] | 'leased' | 'dispatching';
export type FencedOutboxItem<E> = Intent<E> & { id: string; attempts: number };
export type UncertainRow<E> = FencedOutboxItem<E> & { evidenceId?: string; resolvedAt?: string; unresolvedAttempt?: number };
/** An exclusive cursor in the adapter's ascending ID order. Omit it to start a new traversal. */
export type ListUncertainInput = { scope: string; limit: number; afterId?: string | undefined };
export type ResolveUncertainInput = {
  id: string; scope: string; resolution: 'delivered' | 'failed' | 'denied' | 'pending';
  evidenceId: string; nowIso: string;
  /** Compare against the observed attempt so stale read-back cannot resolve a newer uncertainty. */
  expectedAttempt?: number;
};
export type CancelWhereInput<E> = {
  scope: string;
  /** Pure synchronous predicate over detached items. It runs before any of the matching rows change. */
  match: (item: FencedOutboxItem<E>) => boolean;
};
interface FencedOutboxControls<E> {
  /** Bounded, scoped read-back input. It deliberately does not expose a live claim token. */
  listUncertain(input: ListUncertainInput, options?: Empty): Promise<readonly UncertainRow<E>[]>;
  /** Record evidence atomically on an uncertain row. Pending means due now, or cancelled if suppressed. */
  resolveUncertain(input: ResolveUncertainInput, options?: Empty): Promise<boolean>;
  /** Cancel pending work. In-flight work becomes uncertain and cannot be requeued by read-back. */
  cancel(input: { id: string; scope: string }, options?: Empty): Promise<boolean>;
  /** Apply the same cancellation to each matching item in scope and return the number changed. */
  cancelWhere(input: CancelWhereInput<E>, options?: Empty): Promise<number>;
}
/** Full contract implemented by stores supporting manual cancellation and read-back. */
export type FencedOutboxControlPort<E> = FencedOutboxPort<E> & FencedOutboxControls<E>;
export type FencedOutboxTransition = {
  id: string; scope: string; from: FencedOutboxStatus; to: FencedOutboxStatus;
  attempt: number; evidenceId: string | undefined; atIso: string;
};

/**
 * Opt-in durable fencing contract, independent of the legacy OutboxPort and host schema.
 * Adapters own atomic transitions; uncertain rows require host reconciliation, never auto-reclaim.
 * Enqueueing is the separate, opt-in `FencedEnqueuePort`.
 */
export interface FencedOutboxPort<E> extends Partial<FencedOutboxControls<E>> {
  /**
   * Optional cheap read for `checkOutboxDue`: across the given scopes, the earliest next attempt of a
   * pending row or lease expiry of a leased or dispatching row; null when none is waiting.
   */
  nextDueAt?(input: { scopes: readonly string[] }, options?: Empty): Promise<string | null>;
  /**
   * Recover at most limit expired rows in scope. A leased row never passed the beginDispatch fence,
   * so it was provably never sent: return it to pending. Only dispatching rows become uncertain.
   */
  recoverExpired(input: { scope: string; nowIso: string; limit: number }, options?: Empty): Promise<number>;
  /** Claim only due pending rows in scope; persist a fresh token, lease and incremented attempts. */
  claimReady(input: { scope: string; batchSize: number; nowIso: string; claimLeaseMs: number }, options?: Empty): Promise<readonly FencedClaim<E>[]>;
  /** Atomically persist leased → dispatching under the complete fence; false denies dispatch. */
  beginDispatch(input: Fence, options?: Empty): Promise<boolean>;
  /**
   * Atomically complete under the fence. Leased rows permit denied, failed, uncertain or pending;
   * dispatching rows permit delivered, failed, uncertain or pending. Other transitions return
   * false, including attempts to release uncertain/terminal rows. Pending requires a confirmed
   * no-effect outcome by default after dispatch (or an explicitly idempotent destination). Before
   * dispatch it may defer a lease that never sent. A failure here must never be interpreted as a
   * transport failure/retry. Cancellation is done by the separate control port.
   * Leased-to-pending refunds the unsent attempt. Dispatching-to-pending with `retainUncertainty`
   * persists the earliest unresolved send until delivery or an evidence-backed resolution.
   */
  complete(input: Fence & { completion: Completion }, options?: Empty): Promise<boolean>;
}

/**
 * Opt-in idempotent enqueue for fenced rows; `Tx` is the host's live transaction session type.
 * Run the exported `fencedOutboxConformance` cases against every adapter.
 * @example await outbox.enqueueWithReceipt({ intent }, { transaction: liveSession });
 */
export interface FencedEnqueuePort<E, Tx> {
  /**
   * Atomically insert under unique (scope, idempotencyKey), or compare the digest with the original:
   * equal is `existing`, different is a conflict that preserves the original row and its event.
   * A supplied transaction is the caller's exact live session: the insert joins it, so it commits or
   * rolls back with the caller's own intent writes, and enqueue never opens, commits or retries
   * another. Reject closed or unsupported sessions. Without one, the insert commits on its own.
   * A key inserted by another still-open transaction is never inserted twice: wait for it or reject.
   * An abandoned open transaction keeps its key reserved indefinitely, so callers settle it (finally).
   */
  enqueueWithReceipt(required: { intent: EnqueueIntent<E> }, optional?: { transaction?: Tx }): Promise<EnqueueReceipt>;
}
