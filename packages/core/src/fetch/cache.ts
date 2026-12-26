import { observed } from '../errors/idioms.js';
import type { Clock } from '../primitives/time.js';
import type { QueryKey } from './types.js';

/**
 * Ten seconds covers reading, closing and reopening a record or bouncing between screens
 * without paying for another identical request. Five seconds was too short for that read
 * cycle; thirty seconds exposed more other-operator staleness than the conservative initial
 * shared default should allow. There is no default polling/focus refresh, so this bounds
 * the extra exposure on a quick revisit. Write invalidation bypasses freshness; reads that
 * must be fresh on every mount can choose staleTime: 0 without lowering every query default.
 */
export const DEFAULT_STALE_TIME = 10_000;
/** Minimum time an unobserved entry is kept; both adapters retain max(this, staleTime). */
export const IDLE_RETENTION = 5 * 60_000;


export interface QueryCacheSchedulerPort {
  schedule(required: { callback: () => void; delayMs: number }): unknown;
  cancel(required: { handle: unknown }): void;
}
/** Host connectivity and focus signals; the cache itself has no DOM dependency. */
export interface FetchQueryEnvironmentPort {
  isOnline(): boolean;
  subscribeOnline(required: { listener: (online: boolean) => void }): () => void;
  subscribeFocus(required: { listener: () => void }): () => void;
}
export interface FetchQueryCacheRequired {
  clock: Clock;
  scheduler: QueryCacheSchedulerPort;
}
export interface FetchQueryCacheOptions {
  environment?: FetchQueryEnvironmentPort;
}

export interface QueryState {
  data: unknown;
  error: Error | null;
  status: 'pending' | 'success' | 'error';
  isFetching: boolean;
}

export interface QueryObserver {
  fetch: () => Promise<unknown>;
  staleTime: number;
  focus: boolean;
}

export interface CacheEntry {
  key: QueryKey;
  state: QueryState;
  updatedAt: number;
  invalidated: boolean;
  replacement: number;
  pending: Promise<unknown> | undefined;
  pendingRead: { fetch: () => Promise<unknown>; staleTime: number } | undefined;
  listeners: Set<() => void>;
  observers: Set<QueryObserver>;
  retention: number;
  eviction: unknown;
}

// Normalize unknown promise rejections once so consumers receive Error without repeating
// the same narrowing boilerplate at every read and write call site.
export function toQueryError({ value }: { value: unknown }, _optional: Record<string, never> = {}): Error {
  if (value instanceof Error) return value;
  return new Error(typeof value === 'string' && value.trim() ? value : 'request failed');
}

/** One provider-owned cache. Requests are shared by structural primitive keys.
 * Failed reads retain earlier data; replacement writes supersede older requests.
 * Idle entries live for at least five minutes or their declared freshness period. */
export class FetchQueryCache {
  private readonly entries = new Map<string, CacheEntry>();
  private disposed = false;
  private readonly clock: Clock;
  private readonly scheduler: QueryCacheSchedulerPort;
  private readonly environment: FetchQueryEnvironmentPort | undefined;
  private online: boolean;
  private readonly onlineWaiters = new Set<() => void>();
  private releaseEnvironment: (() => void) | undefined;

  constructor({ clock, scheduler }: FetchQueryCacheRequired, { environment }: FetchQueryCacheOptions = {}) {
    this.clock = clock;
    this.scheduler = scheduler;
    this.environment = environment;
    this.online = environment?.isOnline() ?? true;
  }

  entry({ key }: { key: QueryKey }, { staleTime = DEFAULT_STALE_TIME }: { staleTime?: number } = {}): CacheEntry {
    const hash = JSON.stringify(key);
    let entry = this.entries.get(hash);
    if (!entry) {
      entry = {
        key: [...key], state: { data: undefined, error: null, status: 'pending', isFetching: false },
        updatedAt: 0, invalidated: false, replacement: 0, pending: undefined, pendingRead: undefined,
        listeners: new Set(), observers: new Set(),
        retention: IDLE_RETENTION, eviction: undefined,
      };
      this.entries.set(hash, entry);
      this.deferInitialEviction(entry);
    }
    // An imperative load has no standing observer: idle eviction must not drop a value
    // earlier than its declared freshness and unexpectedly force another network request.
    const previousRetention = entry.retention;
    entry.retention = Math.max(previousRetention, staleTime);
    // A passive lookup keeps its existing idle deadline unless the requested retention grows.
    if (entry.eviction !== undefined && entry.retention !== previousRetention) this.scheduleEviction(entry);
    return entry;
  }

  fresh({ entry, staleTime }: { entry: CacheEntry; staleTime: number }): boolean {
    return entry.state.data !== undefined && !entry.invalidated && this.clock.nowMs() - entry.updatedAt < staleTime;
  }

  subscribe({ entry, listener }: { entry: CacheEntry; listener: () => void }): () => void {
    this.cancelEviction(entry);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); this.scheduleEviction(entry); };
  }

  observe({ entry, observer }: { entry: CacheEntry; observer: QueryObserver }): () => void {
    this.cancelEviction(entry);
    entry.observers.add(observer);
    return () => { entry.observers.delete(observer); this.scheduleEviction(entry); };
  }

  /** Cache hits respect freshness; explicit refreshes restart background reads.
   * Initial reads still deduplicate because no earlier successful data exists to refresh. */
  load<T>({ entry, fetch: read, staleTime }: { entry: CacheEntry; fetch: () => Promise<T>; staleTime: number }, { force = false }: { force?: boolean } = {}): Promise<T> {
    this.cancelEviction(entry);
    if (entry.pending && (!force || entry.state.data === undefined)) return entry.pending as Promise<T>;
    if (!force && this.fresh({ entry: entry, staleTime: staleTime })) {
      this.scheduleEviction(entry);
      return Promise.resolve(entry.state.data as T);
    }
    // Shared per key across loader instances: a replacement while this request is out
    // must win over its older answer, not just protect the instance that issued the write.
    const replacement = entry.replacement;
    const run = (): Promise<T> => {
      // A queued offline refresh may have been superseded before reconnection.
      if (entry.pending !== pending) return this.supersedingResult<T>({ entry });
      this.publish(entry, { ...entry.state, isFetching: true });
      return read();
    };
    const pending: Promise<T> = Promise.resolve().then(() => {
      if (this.online) return run();
      this.publish(entry, { ...entry.state, isFetching: false });
      return this.runOnline({ run });
    }).then(value => {
      // Undefined is never successful query data, including an initial or background read.
      // Thrown here so the rejection path below handles it (a replacement still supersedes it).
      if (value === undefined) throw new Error(`${JSON.stringify(entry.key)} data is undefined`);
      return value;
    }).then(
      value => this.settleSuccess<T>({ entry, pending, replacement, value }),
      error => this.settleFailure<T>({ entry, pending, replacement, error }),
    ).finally(() => this.finishPending({ entry, pending }));
    entry.pending = pending;
    entry.pendingRead = { fetch: read, staleTime };
    // Mark handled even when a UI caller deliberately discards the promise.
    observed({ promise: pending });
    // Like TanStack's background refetches, retain the last error until success clears it
    // or another failure replaces it. Extend that rule to retries without cached data:
    // starting a request is not evidence of recovery; isFetching reports its progress.
    const state = entry.state.data === undefined ? { ...entry.state, status: 'pending' as const } : entry.state;
    this.publish(entry, { ...state, isFetching: this.online });
    return pending;
  }

  private settleSuccess<T>({ entry, pending, replacement, value }: { entry: CacheEntry; pending: Promise<T>; replacement: number; value: T }): T | Promise<T> {
    // Only the current request may publish or clear invalidation. An older transport
    // need not support abort: its callers follow the replacement request instead.
    if (entry.pending !== pending) return this.supersedingResult<T>({ entry });
    // Arbitration and publication share this continuation: a microtask between them would
    // let an older result overwrite a replacement accepted after arbitration.
    if (replacement !== entry.replacement) {
      this.publish(entry, { ...entry.state, isFetching: false });
      return entry.state.data as T;
    }
    entry.updatedAt = this.clock.nowMs();
    entry.invalidated = false;
    this.publish(entry, { data: value, error: null, status: 'success', isFetching: false });
    return value;
  }

  private settleFailure<T>({ entry, pending, replacement, error }: { entry: CacheEntry; pending: Promise<T>; replacement: number; error: unknown }): T | Promise<T> {
    if (entry.pending !== pending) return this.supersedingResult<T>({ entry });
    // A replacement write is newer than this read's failure as well as its data.
    // Keep the write's timestamp and freshness; only settle the obsolete fetch flag.
    if (replacement !== entry.replacement) {
      this.publish(entry, { ...entry.state, isFetching: false });
      return entry.state.data as T;
    }
    entry.invalidated = true;
    this.publish(entry, { ...entry.state, error: toQueryError({ value: error }), status: 'error', isFetching: false });
    throw error;
  }

  private finishPending<T>({ entry, pending }: { entry: CacheEntry; pending: Promise<T> }): void {
    if (entry.pending !== pending) return;
    entry.pending = undefined;
    entry.pendingRead = undefined;
    this.scheduleEviction(entry);
  }

  replace({ entry, data }: { entry: CacheEntry; data: unknown }): void {
    entry.replacement += 1;
    entry.updatedAt = this.clock.nowMs();
    entry.invalidated = false;
    this.publish(entry, { data, error: null, status: 'success', isFetching: entry.state.isFetching });
    this.scheduleEviction(entry);
  }

  invalidate({ prefix }: { prefix: QueryKey }): void {
    for (const entry of this.entries.values()) {
      if (!prefix.every((part, index) => entry.key[index] === part)) continue;
      entry.invalidated = true;
      // Revoke loader-only requests too: an active parent may read this child after
      // the write. Its next load must start after invalidation, never join old bytes.
      const pendingRead = entry.pendingRead;
      entry.pending = undefined;
      entry.pendingRead = undefined;
      if (entry.observers.size) {
        const observer = entry.observers.values().next().value as QueryObserver | undefined;
        if (observer) void this.load({ entry, fetch: observer.fetch, staleTime: observer.staleTime }, { force: true });
      } else if (pendingRead) {
        // An awaiting loader still needs an answer even if no observer is mounted.
        void this.load({ entry, ...pendingRead });
      }
    }
  }

  onFocus(): void {
    for (const entry of this.entries.values()) {
      const observer = [...entry.observers].find(value => value.focus && !this.fresh({ entry: entry, staleTime: value.staleTime }));
      // Environmental refreshes share a request already underway, unlike an explicit gesture.
      if (observer && !entry.pending) void this.load({ entry: entry, fetch: observer.fetch, staleTime: observer.staleTime });
    }
  }

  /** Execute a read/write once connectivity returns; failures are not retried.
   * @param required.run Operation to invoke online.
   * @returns The operation's original result or rejection. */
  runOnline<T>({ run }: { run: () => Promise<T> }): Promise<T> {
    if (this.online) return Promise.resolve().then(() => {
      // Connectivity may change between queuing the operation and its invocation.
      if (!this.online) return this.runOnline({ run });
      return run();
    });
    return new Promise<void>(resolve => { this.onlineWaiters.add(resolve); }).then(() => this.runOnline({ run }));
  }

  /** Stop timers on provider disposal; reactivate for React's effect replay. */
  activate(): void {
    if (this.disposed) {
      this.disposed = false;
      for (const entry of this.entries.values()) this.scheduleEviction(entry);
    }
    if (!this.environment || this.releaseEnvironment) return;
    const releaseOnline = this.environment.subscribeOnline({ listener: online => this.onOnline({ online }) });
    const releaseFocus = this.environment.subscribeFocus({ listener: () => this.onFocus() });
    this.releaseEnvironment = () => { releaseOnline(); releaseFocus(); };
    this.onOnline({ online: this.environment.isOnline() });
  }
  dispose(): void {
    this.disposed = true;
    this.releaseEnvironment?.();
    this.releaseEnvironment = undefined;
    for (const entry of this.entries.values()) this.cancelEviction(entry);
  }

  private onOnline({ online }: { online: boolean }): void {
    const reconnect = online && !this.online;
    this.online = online;
    if (!online) return;
    for (const resume of this.onlineWaiters) resume();
    this.onlineWaiters.clear();
    if (!reconnect) return;
    for (const entry of this.entries.values()) {
      const observer = [...entry.observers].find(value => !this.fresh({ entry, staleTime: value.staleTime }));
      // A paused request already owns its resumption; restarting it here would double-fetch.
      if (observer && !entry.pending) void this.load({ entry, fetch: observer.fetch, staleTime: observer.staleTime });
    }
  }

  /** Follow newer work, retaining cached data or propagating a failed cold replacement. */
  private async supersedingResult<T>({ entry }: { entry: CacheEntry }, _options: Record<string, never> = {}): Promise<T> {
    if (entry.pending) return entry.pending as Promise<T>;
    if (entry.state.data === undefined && entry.state.error !== null) throw entry.state.error;
    return entry.state.data as T;
  }

  private publish(entry: CacheEntry, state: QueryState): void {
    entry.state = state;
    for (const listener of entry.listeners) listener();
  }

  private cancelEviction(entry: CacheEntry): void {
    if (entry.eviction !== undefined) this.scheduler.cancel({ handle: entry.eviction });
    entry.eviction = undefined;
  }

  private deferInitialEviction(entry: CacheEntry): void {
    // Let the caller subscribe or start a load before deciding whether the new entry is idle.
    queueMicrotask(() => {
      if (entry.eviction === undefined) this.scheduleEviction(entry);
    });
  }

  private scheduleEviction(entry: CacheEntry): void {
    this.cancelEviction(entry);
    const inUse = entry.listeners.size > 0 || entry.observers.size > 0 || Boolean(entry.pending);
    if (this.disposed || inUse || !Number.isFinite(entry.retention)) return;
    entry.eviction = this.scheduler.schedule({ callback: () => this.entries.delete(JSON.stringify(entry.key)), delayMs: entry.retention });
  }
}
