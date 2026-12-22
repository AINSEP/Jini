import type {
  CancelWhereInput, Completion, Empty, EnqueueIntent, EnqueueReceipt, Fence, FencedClaim, FencedEnqueuePort,
  FencedOutboxControlPort, FencedOutboxStatus, ListUncertainInput, ResolveUncertainInput, UncertainRow,
} from './ports.js';
import { canComplete, cancelStatus, completionUncertainty, resolvedStatus, uncertaintyLimit } from './fenced-state.js';

const EPOCH = new Date(0).toISOString();
const settleError = (errors: unknown[]): unknown =>
  errors.length === 1 ? errors[0] : new AggregateError(errors, 'transaction rollback failed');

/** A stored fenced row; the original request digest stays with it for replay comparison. */
export type InMemoryFencedRow<E> = FencedClaim<E> & {
  requestDigest: string; nextAttemptAt: string;
  status: FencedOutboxStatus;
  suppressed?: boolean; evidenceId?: string; resolvedAt?: string;
};

function asItem<E>({ event, id, scope, attempts, idempotencyKey, evidenceId, resolvedAt, unresolvedAttempt }: InMemoryFencedRow<E>): UncertainRow<E> {
  return structuredClone({ event, id, scope, attempts, idempotencyKey,
    ...(evidenceId === undefined ? {} : { evidenceId }), ...(resolvedAt === undefined ? {} : { resolvedAt }),
    ...(unresolvedAttempt === undefined ? {} : { unresolvedAttempt }) });
}

function applyCompletion<E>(row: InMemoryFencedRow<E>, completion: Completion): void {
  const from = row.status;
  const unresolved = completionUncertainty({ from, attempts: row.attempts, unresolvedAttempt: row.unresolvedAttempt, completion });
  if (unresolved === undefined) delete row.unresolvedAttempt;
  else row.unresolvedAttempt = unresolved;
  row.status = completion.status;
  if (completion.status !== 'pending') return;
  row.nextAttemptAt = completion.nextAttemptAt;
  if (from === 'leased') row.attempts -= 1;
}

function cancellation<E>(row: InMemoryFencedRow<E>): 'cancelled' | 'uncertain' | undefined {
  return cancelStatus({ status: row.status, suppressed: row.suppressed === true });
}

function suppress<E>(row: InMemoryFencedRow<E>): boolean {
  const status = cancellation(row);
  if (status === undefined) return false;
  row.status = status;
  row.suppressed = true;
  return true;
}

/**
 * Caller-owned in-memory unit of work. Writers join it with a commit and a rollback action; it
 * settles exactly once, and joining or settling a settled transaction throws. If any joined commit
 * throws, every joined rollback runs (including for writes whose commit already ran), the
 * transaction settles rolled-back, and the error propagates. Each rollback runs even when an earlier
 * one throws; a single error propagates as itself, several (the commit error first) as an AggregateError.
 */
export class InMemoryTransaction {
  #status: 'open' | 'committed' | 'rolled-back' = 'open';
  readonly #joined: { commit: () => void; rollback: () => void }[] = [];

  get status(): 'open' | 'committed' | 'rolled-back' { return this.#status; }
  /** Register a write that lands on commit and is undone on rollback, even after its commit ran. */
  join(required: { commit: () => void; rollback: () => void }, _optional: Empty = {}): void {
    this.#assertOpen();
    this.#joined.push(required);
  }
  commit(): void {
    this.#assertOpen();
    try {
      for (const write of this.#joined) write.commit();
    } catch (error) {
      throw settleError([error, ...this.#rollbackAll()]);
    }
    this.#status = 'committed';
  }
  rollback(): void {
    this.#assertOpen();
    const errors = this.#rollbackAll();
    if (errors.length > 0) throw settleError(errors);
  }
  /** Undo every joined write; one throwing rollback must not leave the later writes (e.g. a released outbox row) in place. */
  #rollbackAll(): unknown[] {
    this.#status = 'rolled-back';
    const errors: unknown[] = [];
    for (const write of this.#joined) {
      try { write.rollback(); } catch (error) { errors.push(error); }
    }
    return errors;
  }
  #assertOpen(): void {
    if (this.#status !== 'open') throw new TypeError(`transaction already ${this.#status}`);
  }
}

/**
 * Reference fenced adapter for tests and hosts. Each async method mutates synchronously before
 * returning its promise, so competing claims cannot interleave inside a transition. It opens no real
 * DB: a row enqueued in a transaction is claimable only once it commits, and its key stays reserved
 * meanwhile: any other writer enqueueing that key is rejected (a real DB would block it instead).
 */
export class InMemoryFencedOutbox<E> implements FencedOutboxControlPort<E>, FencedEnqueuePort<E, InMemoryTransaction> {
  readonly rows = new Map<string, InMemoryFencedRow<E>>();
  /** Rows still owned by an open transaction; commit releases them, rollback deletes them. */
  readonly #uncommitted = new Map<string, InMemoryTransaction>();
  #sequence = 0;

  async enqueueWithReceipt(required: { intent: EnqueueIntent<E> }, optional: { transaction?: InMemoryTransaction } = {}): Promise<EnqueueReceipt> {
    const { intent } = required;
    const { transaction } = optional;
    if (transaction && transaction.status !== 'open') throw new TypeError('enqueue requires an open transaction');
    const original = [...this.rows.values()].find(candidate => candidate.scope === intent.scope
      && candidate.idempotencyKey === intent.idempotencyKey);
    if (original && !this.#visible({ id: original.id, transaction })) throw new Error('idempotency key is reserved by another open transaction');
    if (original) {
      return original.requestDigest === intent.requestDigest ? { status: 'existing' }
        : { status: 'conflict', reason: 'request-digest-mismatch' };
    }
    this.#sequence += 1;
    const id = `row-${this.#sequence}`;
    this.rows.set(id, { ...structuredClone(intent), id, claimToken: '', leaseExpiresAt: EPOCH,
      attempts: 0, status: 'pending', nextAttemptAt: EPOCH });
    if (transaction) this.#joinInsert({ id, transaction });
    return { status: 'inserted' };
  }
  async nextDueAt({ scopes }: { scopes: readonly string[] }, _options: Empty = {}): Promise<string | null> {
    const times = [...this.rows.values()]
      .filter(row => scopes.includes(row.scope) && !this.#uncommitted.has(row.id))
      .map(row => this.#dueTime(row)).filter(time => time !== undefined);
    return times.sort()[0] ?? null;
  }
  #dueTime(row: InMemoryFencedRow<E>): string | undefined {
    if (row.status === 'pending') return row.nextAttemptAt;
    return row.status === 'leased' || row.status === 'dispatching' ? row.leaseExpiresAt : undefined;
  }
  async recoverExpired(input: { scope: string; nowIso: string; limit: number }, _options: Empty = {}): Promise<number> {
    const expired = [...this.rows.values()].filter(candidate => candidate.scope === input.scope
      && ['leased', 'dispatching'].includes(candidate.status) && candidate.leaseExpiresAt <= input.nowIso).slice(0, input.limit);
    for (const candidate of expired) {
      if (candidate.status === 'leased') candidate.status = 'pending';
      else applyCompletion(candidate, { status: 'uncertain' });
    }
    return expired.length;
  }
  async claimReady(input: { scope: string; batchSize: number; nowIso: string; claimLeaseMs: number }, _options: Empty = {}): Promise<readonly FencedClaim<E>[]> {
    const ready = [...this.rows.values()].filter(candidate => candidate.scope === input.scope
      && candidate.status === 'pending' && candidate.nextAttemptAt <= input.nowIso
      && !this.#uncommitted.has(candidate.id)).slice(0, input.batchSize);
    for (const candidate of ready) {
      candidate.status = 'leased';
      this.#sequence += 1;
      candidate.claimToken = `token-${this.#sequence}`;
      candidate.leaseExpiresAt = new Date(Date.parse(input.nowIso) + input.claimLeaseMs).toISOString();
      ++candidate.attempts;
    }
    return structuredClone(ready);
  }
  async beginDispatch(input: Fence, _options: Empty = {}): Promise<boolean> {
    const candidate = this.#fenced(input);
    if (candidate?.status !== 'leased') return false;
    candidate.status = 'dispatching';
    return true;
  }
  async complete(input: Fence & { completion: Completion }, _options: Empty = {}): Promise<boolean> {
    const candidate = this.#fenced(input);
    if (!candidate || !canComplete({ from: candidate.status, to: input.completion.status })) return false;
    applyCompletion(candidate, input.completion);
    return true;
  }
  async listUncertain(input: ListUncertainInput, _options: Empty = {}): Promise<readonly UncertainRow<E>[]> {
    const limit = uncertaintyLimit(input.limit);
    return [...this.rows.values()].filter(row => row.scope === input.scope && row.status === 'uncertain')
      .filter(row => input.afterId === undefined || row.id > input.afterId)
      .sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1)
      .slice(0, limit).map(asItem);
  }
  async resolveUncertain(input: ResolveUncertainInput, _options: Empty = {}): Promise<boolean> {
    const row = this.rows.get(input.id);
    if (row?.scope !== input.scope || row.status !== 'uncertain') return false;
    if (input.expectedAttempt !== undefined && row.attempts !== input.expectedAttempt) return false;
    row.status = resolvedStatus({ ...input, suppressed: row.suppressed === true });
    if (row.status === 'pending') row.nextAttemptAt = input.nowIso;
    row.evidenceId = input.evidenceId;
    row.resolvedAt = input.nowIso;
    delete row.unresolvedAttempt;
    return true;
  }
  async cancel(input: { id: string; scope: string }, _options: Empty = {}): Promise<boolean> {
    const row = this.rows.get(input.id);
    if (row?.scope !== input.scope || this.#uncommitted.has(row.id)) return false;
    return suppress(row);
  }
  async cancelWhere(input: CancelWhereInput<E>, _options: Empty = {}): Promise<number> {
    const candidates = [...this.rows.values()].filter(row => row.scope === input.scope
      && !this.#uncommitted.has(row.id) && cancellation(row) !== undefined);
    const matches = candidates.filter(row => input.match(asItem(row)));
    for (const row of matches) suppress(row);
    return matches.length;
  }
  #fenced(input: Fence): InMemoryFencedRow<E> | undefined {
    const candidate = this.rows.get(input.id);
    if (!candidate || candidate.scope !== input.scope || candidate.claimToken !== input.claimToken) return;
    if (candidate.leaseExpiresAt <= input.nowIso) return;
    return candidate;
  }
  #visible(input: { id: string; transaction: InMemoryTransaction | undefined }): boolean {
    const owner = this.#uncommitted.get(input.id);
    return owner === undefined || owner === input.transaction;
  }
  /** The insert joins the caller's transaction instead of committing on its own. */
  #joinInsert(input: { id: string; transaction: InMemoryTransaction }): void {
    this.#uncommitted.set(input.id, input.transaction);
    input.transaction.join({
      commit: () => { this.#uncommitted.delete(input.id); },
      rollback: () => { this.#uncommitted.delete(input.id); this.rows.delete(input.id); },
    });
  }
}
