import type {
  DomainEvent,
  EventBusPort,
  OutboxPort,
  OutboxRecord,
} from "@jini-ai/core/contracts/events";

import { DEFAULT_OUTBOX_CLAIM_LEASE_MS } from "./outbox/policy.js";

/**
 * @file In-memory implementations of the event bus and outbox contracts.
 *
 * Purpose:
 * Provides zero-infrastructure adapters so a host can run immediately
 * without a database, queue, or broker.
 *
 * How it relates to the project:
 * - Implements `EventBusPort` / `OutboxPort` from `@jini-ai/core/contracts/events`.
 * - A host composition root can use them as the concrete runtime wiring in development.
 * - Works with `processDomainOutbox` (`./domain-outbox.ts`) to demonstrate hybrid sync + async flow.
 * - Used by tests to validate behavior without external dependencies.
 *
 * Architectural role:
 * Local adapter implementations. Production adapters can replace these later
 * (Postgres outbox, Redis/Kafka/NATS bus, etc.) without touching feature logic.
 */
export class InMemoryEventBus implements EventBusPort {
  /** Map of event name -> subscribed handlers. */
  private handlers = new Map<string, Array<(event: DomainEvent) => Promise<void>>>();
  /** Handlers subscribed to every event regardless of name (C-009). */
  private allHandlers: Array<(event: DomainEvent) => Promise<void>> = [];

  /** Publish a single event to all handlers registered for `event.name`, then every `subscribeAll` handler. */
  async publish<TPayload>(event: DomainEvent<TPayload>): Promise<void> {
    // Capture both groups before any handler can register more listeners.
    const eventHandlers = this.handlers.get(event.name)?.slice() ?? [];
    const allHandlers = this.allHandlers.slice();
    for (const handler of eventHandlers) {
      await handler(event as DomainEvent);
    }
    for (const handler of allHandlers) {
      await handler(event as DomainEvent);
    }
  }

  /** Publish events in order. */
  async publishBatch<TPayload>({ events }: { events: Array<DomainEvent<TPayload>> }): Promise<void> {
    for (const event of events) {
      await this.publish(event);
    }
  }

  /** Register a handler and return an async unsubscriber. */
  async subscribe<TPayload>(
    { eventName, handler }: { eventName: string; handler: (event: DomainEvent<TPayload>) => Promise<void> }
  ): Promise<() => Promise<void>> {
    const subscription = (event: DomainEvent) => handler(event as DomainEvent<TPayload>);
    const list = this.handlers.get(eventName) ?? [];
    list.push(subscription);
    this.handlers.set(eventName, list);

    return async () => {
      // This lookup was once unguarded, for this reason:
      // `subscribe` set this key above and nothing ever deletes a key from `handlers` (unsubscribing
      // replaces the list with a filtered copy), so the list is always present here.
      // That is no longer so. The last unsubscribe releases the event key, hence the guard.
      // Filtering the registration also keeps a repeated unsubscribe safe after another
      // subscriber has reused the key.
      const current = this.handlers.get(eventName);
      if (!current) return;
      const remaining = current.filter((entry) => entry !== subscription);
      if (remaining.length === 0) this.handlers.delete(eventName);
      else this.handlers.set(eventName, remaining);
    };
  }

  /** Register a handler for every event; returns an async unsubscriber (C-009). */
  async subscribeAll({ handler }: { handler: (event: DomainEvent) => Promise<void> }): Promise<() => Promise<void>> {
    const subscription = (event: DomainEvent) => handler(event);
    this.allHandlers.push(subscription);

    return async () => {
      this.allHandlers = this.allHandlers.filter((entry) => entry !== subscription);
    };
  }
}

/** Reject unreadable due times before storing a row that no claim can select. */
function validateDueTime(value: string): void {
  if (!Number.isFinite(Date.parse(value))) throw new RangeError("Invalid outbox due time");
}

/** A row is claimable when it is due and was either never claimed or is held by an expired claim lease. */
function isClaimable({ row, nowMs }: { row: OutboxRecord; nowMs: number }, _options = {}): boolean {
  return (row.status === "pending" || row.status === "processing") && Date.parse(row.nextAttemptAt) <= nowMs;
}

/**
 * In-memory outbox implementation.
 *
 * This mirrors outbox behavior for local execution without a database.
 */
export class InMemoryOutbox implements OutboxPort {
  /** Internal mutable storage for outbox rows. */
  private records: OutboxRecord[] = [];
  /** How long a claim holds a row before it may be claimed again. */
  private readonly claimLeaseMs: number;

  /** @param optional.claimLeaseMs claim lease length (default {@link DEFAULT_OUTBOX_CLAIM_LEASE_MS}). */
  constructor(optional: { claimLeaseMs?: number } = {}) {
    this.claimLeaseMs = optional.claimLeaseMs ?? DEFAULT_OUTBOX_CLAIM_LEASE_MS;
  }

  /** Enqueue a domain event as a pending outbox row, preserving the full envelope. A repeated
   *  `event.id` is a no-op, like `SqlOutboxAdapter.enqueue`. */
  async enqueue(event: DomainEvent): Promise<void> {
    if (this.records.some((record) => record.id === event.id)) return;
    validateDueTime(event.occurredAt);
    this.records.push({
      id: event.id,
      event,
      status: "pending",
      attempts: 0,
      nextAttemptAt: event.occurredAt,
      createdAt: event.occurredAt,
    });
  }

  /**
   * Claim up to `batchSize` rows due at `nowIso`: `"pending"` rows, and `"processing"` rows whose
   * claim lease has expired (their claimer may have died before recording an outcome). Each claimed
   * row is marked `processing`, its `attempts` incremented and its stored `nextAttemptAt` set to the
   * new lease expiry. The returned records are copies that keep the due time they were claimed at,
   * the same shape `SqliteOutboxAdapter.claimPending` returns.
   *
   * @complexity O(stored rows) per claim.
   */
  async claimPending({ batchSize, nowIso }: { batchSize: number; nowIso: string }): Promise<OutboxRecord[]> {
    const nowMs = Date.parse(nowIso);
    const leaseExpiresAt = new Date(nowMs + this.claimLeaseMs).toISOString();
    const due = this.records.filter((row) => isClaimable({ row, nowMs })).slice(0, batchSize);

    return due.map((row) => {
      const claimed: OutboxRecord = { ...row, status: "processing", attempts: row.attempts + 1 };
      row.status = "processing";
      row.attempts = claimed.attempts;
      row.nextAttemptAt = leaseExpiresAt;
      return claimed;
    });
  }

  /** Mark a claimed row as delivered. */
  async markDelivered({ id }: { id: string }): Promise<void> {
    const row = this.records.find((r) => r.id === id);
    if (row?.status === "processing") row.status = "delivered";
  }

  /**
   * Persist the worker's `nextStatus` decision for a failed row. Retry policy belongs to the worker,
   * not storage; this adapter does not evaluate `attempts`.
   */
  async markFailed(
    { id, error, nextAttemptAt, nextStatus }: {
      id: string;
      error: string;
      nextAttemptAt: string;
      nextStatus: Extract<OutboxRecord["status"], "pending" | "failed">;
    }
  ): Promise<void> {
    const row = this.records.find((r) => r.id === id);
    if (row?.status !== "processing") return;
    if (nextStatus === "pending") validateDueTime(nextAttemptAt);
    row.status = nextStatus;
    row.lastError = error;
    row.nextAttemptAt = nextAttemptAt;
  }
}
