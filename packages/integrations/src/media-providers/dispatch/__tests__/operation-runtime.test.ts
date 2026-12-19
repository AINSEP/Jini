import { testHttpClient } from './outbound-fixtures.js';
import { nodeMediaGuardedFetch } from '../node.js';
import { partitionArgs } from '../../../args.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectAsyncOperationRecord } from '../../index.js';
import { createInMemoryAsyncOperationStore } from '../async-operation-store.js';
import type { AsyncOperationPatch, AsyncOperationStore } from '../async-operation-store.js';
import type { MediaOutboundRequestInit } from '../outbound.js';
import { createBearerSigner } from '../polling-adapter.js';
import type { PollingVendorAdapter } from '../polling-adapter.js';
import {
  pollDueOperations,
  recoverAfterRestart,
  startOperation,
} from '../operation-runtime.js';
import type { RenderContext } from '../types.js';

// Existing wire tests inject clients; native ports remain deterministic for adapter tests.
vi.mock('@jini-ai/platform/http/guarded', async (importOriginal) => {
  const original = await importOriginal<typeof import('@jini-ai/platform/http/guarded')>();
  const { testNodeGuardedHttpPorts } = await import('./outbound-fixtures.js');
  return { ...original, createNodeGuardedHttpPorts: testNodeGuardedHttpPorts };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const CTX: RenderContext = {
  surface: 'video',
  model: 'veo-3',
  wireModel: 'veo-3',
  prompt: 'a cat',
  aspect: '16:9',
  length: 5,
  duration: undefined,
  voice: '',
  audioKind: undefined,
  language: 'en',
  loop: false,
  promptInfluence: undefined,
  imageRef: null,
  imageRefs: [],
  requestInit: {},
  speechFormat: 'mp3',
};

const signer = createBearerSigner({
  resolve: () => ({ apiKey: 'sk-test-secret' }),
  missingCredentialMessage: 'no key',
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A vendor whose submit returns the finished artifact immediately. */
function fastAdapter(overrides: Partial<PollingVendorAdapter> = {}): PollingVendorAdapter {
  return {
    expectedLatencyClass: 'fast',
    buildSubmitRequest: () => ({ url: 'https://vendor.test/submit', init: { method: 'POST' }, meta: undefined }),
    parseSubmitResponse: async ({ resp }) => {
      const data = (await resp.json()) as { id?: string; b64?: string };
      if (data.b64) {
        return { kind: 'complete', result: { bytes: Buffer.from(data.b64, 'base64'), providerNote: 'fast done' } };
      }
      return { kind: 'pending', state: { jobId: data.id! } };
    },
    buildPollRequest: ({ state }) => ({ url: `https://vendor.test/jobs/${String(state.jobId)}`, init: {}, meta: undefined }),
    parsePollResponse: async ({ resp }) => {
      const data = (await resp.json()) as { status: string; b64?: string; message?: string };
      if (data.status === 'completed') {
        return { kind: 'complete', result: { bytes: Buffer.from(data.b64!, 'base64'), providerNote: 'polled done' } };
      }
      if (data.status === 'failed') return { kind: 'failed', message: data.message ?? 'vendor failed' };
      return { kind: 'pending' };
    },
    ...overrides,
  };
}

/**
 * Wraps a real store so its `update` throws for the first `failTimes` calls (or forever, when
 * `failTimes === Infinity`) before delegating — simulating the transient persistence failure the
 * audit describes: the vendor round trip already succeeded, and only the write that records it is
 * unlucky.
 */
function withFlakyUpdate(store: AsyncOperationStore, failTimes: number): AsyncOperationStore {
  let calls = 0;
  return {
    ...store,
    update: async ({ id, patch }: { id: string; patch: AsyncOperationPatch }) => {
      calls += 1;
      if (calls <= failTimes) throw new Error('transient store outage');
      return store.update({ id: id, patch: patch });
    },
  };
}

describe('startOperation', () => {
    it('returns {done:true} in the same round trip when a fast vendor answers inside the grace window', async () => {
        const store = createInMemoryAsyncOperationStore();
        const fetchImpl = vi.fn(async () => json({ b64: Buffer.from('MP4').toString('base64') }));
        const outcome = await startOperation(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 500 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        expect(outcome.done).toBe(true);
        expect(outcome.done && outcome.result.bytes.toString()).toBe('MP4');
        expect((await store.get({ id: outcome.operationId }))?.status).toBe('succeeded');
    });
    it('persists the operation row BEFORE the first fetch is issued', async () => {
        const store = createInMemoryAsyncOperationStore();
        let rowsAtFetchTime = 0;
        const fetchImpl = vi.fn(async () => {
            rowsAtFetchTime = (await store.listByOwner({ ownerRef: 'run-1' })).length;
            return json({ b64: Buffer.from('X').toString('base64') });
        });
        await startOperation(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 500 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        // Crash safety is a consequence of this ordering, not a separate mechanism.
        expect(rowsAtFetchTime).toBe(1);
    });
    it('hands back {done:false, operationId} when a fast vendor overruns the grace window, and still settles the row', async () => {
        const store = createInMemoryAsyncOperationStore();
        const fetchImpl = vi.fn(async () => {
            await new Promise((r) => setTimeout(r, 120));
            return json({ b64: Buffer.from('LATE').toString('base64') });
        });
        const outcome = await startOperation(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 10 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        expect(outcome.done).toBe(false);
        // The grace window is a race, not a fork: the same in-flight submit keeps going and writes
        // its own outcome into the row the caller already holds an id for.
        await vi.waitFor(async () => {
            expect((await store.get({ id: outcome.operationId }))?.status).toBe('succeeded');
        });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
    it('moves a pending submit to "polling" carrying the vendor handle, never the credential', async () => {
        const store = createInMemoryAsyncOperationStore();
        const fetchImpl = vi.fn(async () => json({ id: 'job-77' }));
        const outcome = await startOperation(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 500 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        const row = await store.get({ id: outcome.operationId });
        expect(outcome.done).toBe(false);
        expect(row?.status).toBe('polling');
        expect(row?.state).toEqual({ jobId: 'job-77' });
        expect(JSON.stringify(row)).not.toContain('sk-test-secret');
    });
    it('signs the request without the adapter ever seeing the secret', async () => {
        const store = createInMemoryAsyncOperationStore();
        let seenAuth: string | undefined;
        const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
            seenAuth = (init.headers as Record<string, string>).authorization;
            return json({ b64: Buffer.from('X').toString('base64') });
        });
        let unsignedInit: MediaOutboundRequestInit | undefined;
        const base = fastAdapter();
        const adapter: PollingVendorAdapter = {
            ...base,
            buildSubmitRequest: ({ ctx }) => {
                const built = base.buildSubmitRequest({ ctx: ctx });
                unsignedInit = built.init;
                return built;
            },
        };
        await startOperation(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapter, ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 500 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        // What the adapter produced carried no auth; the signer added it beneath the adapter.
        expect((unsignedInit?.headers as Record<string, string> | undefined)?.authorization).toBeUndefined();
        expect(seenAuth).toBe('Bearer sk-test-secret');
    });
    it('persists a terminal submit failure through a transient write error without resubmitting', async () => {
        const realStore = createInMemoryAsyncOperationStore();
        const store = withFlakyUpdate(realStore, 1);
        const fetchImpl = vi.fn(async () => json({ rejected: true }));
        const adapter = {
            ...fastAdapter(),
            parseSubmitResponse: async () => { throw new Error('vendor refused generation'); },
        };
        const outcome = await startOperation({
            store, signer, adapter, ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1',
        }, { httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch, persistRetryDelaysMs: [1], graceMs: 500 });
        expect(outcome.done).toBe(false);
        expect((await realStore.get({ id: outcome.operationId }))).toMatchObject({
            status: 'failed', error: { message: 'vendor refused generation' },
        });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
    it('retries a failed submission write without repeating the submit or saving a secret', async () => {
        const store = createInMemoryAsyncOperationStore();
        const fetchImpl = vi.fn(async () => json({}));
        const adapter = fastAdapter({ parseSubmitResponse: async () => {
            throw Object.assign(new Error('Refused Bearer abcdefghijklmnop'), { code: 'DENIED', status: 403 });
        } });
        const result = await startOperation({ store: withFlakyUpdate(store, 1), signer, adapter, ctx: CTX,
            providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1' }, {
            httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch, persistRetryDelaysMs: [1], graceMs: 500,
        });
        const row = await store.get({ id: result.operationId });
        expect(row?.status).toBe('failed');
        expect(row?.error?.failure).toMatchObject({ code: 'DENIED', status: 403, vendorMessage: expect.stringContaining('Refused') });
        expect(JSON.stringify(row)).not.toContain('abcdefghijklmnop');
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('projects a failed operation into the strict legacy row shape', async () => {
        const store = createInMemoryAsyncOperationStore();
        const adapter = fastAdapter({ parseSubmitResponse: async () => {
            throw Object.assign(new Error('Request refused'), { code: 'DENIED', status: 403 });
        } });
        const result = await startOperation({
            store, signer, adapter, ctx: CTX, providerId: 'example', routeKey: 'video', ownerRef: 'run-1',
        }, {
            httpClient: testHttpClient(async () => json({})), guardedFetch: nodeMediaGuardedFetch, graceMs: 500,
        });

        const record = await store.get({ id: result.operationId });
        expect(record?.status).toBe('failed');
        expect(record?.error?.failure).toMatchObject({ code: 'DENIED', status: 403 });
        expect(projectAsyncOperationRecord({ record: record! })).toStrictEqual({
            ...record,
            error: { message: 'Request refused', status: 403, code: 'DENIED' },
        });
        expect(record?.error?.failure).toMatchObject({ code: 'DENIED', status: 403 });
        const withoutError = { ...record!, error: null };
        expect(projectAsyncOperationRecord({ record: withoutError })).toStrictEqual(withoutError);
    });

    it('retries a transient persistence failure after a successful submit instead of losing the job handle to a "failed" label', async () => {
        // Regression: the vendor accepted and (presumably) billed the submit, returning `job-77`. The
        // very next write — persisting that handle as `polling` — fails once, transiently. The old
        // code's catch marked the row terminally `'failed'` with no state, stranding a paid vendor job
        // that boot recovery would never look at again (it ignores terminal rows).
        const realStore = createInMemoryAsyncOperationStore();
        const flakyStore = withFlakyUpdate(realStore, 1); // fails once, then the retry succeeds
        const fetchImpl = vi.fn(async () => json({ id: 'job-77' }));
        const outcome = await startOperation(...partitionArgs({ value: { ...{ store: flakyStore, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch, persistRetryDelaysMs: [1] }, ...{ adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 500 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        const row = await realStore.get({ id: outcome.operationId });
        expect(row?.status).toBe('polling');
        expect(row?.state).toEqual({ jobId: 'job-77' });
        expect(row?.status).not.toBe('failed');
    });
    it('leaves the row "submitted" rather than falsely "failed" when the post-submit write keeps failing, so boot recovery can still reconcile it', async () => {
        // Regression, sustained-outage variant: every retry of the post-submit write fails. The row
        // must not be silently marked `'failed'` (which boot recovery ignores as terminal) — it must
        // stay at `'submitted'`, which `recoverAfterRestart`'s crash-gap handling already knows how to
        // pick up and route to `'unknown'` for manual reconciliation rather than lose entirely.
        const realStore = createInMemoryAsyncOperationStore();
        const flakyStore = withFlakyUpdate(realStore, Infinity); // never recovers
        const fetchImpl = vi.fn(async () => json({ id: 'job-77' }));
        const outcome = await startOperation(...partitionArgs({ value: { ...{ store: flakyStore, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch, persistRetryDelaysMs: [1, 1] }, ...{ adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 500 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        const row = await realStore.get({ id: outcome.operationId });
        expect(row?.status).toBe('submitted');
        expect(row?.status).not.toBe('failed');
        // Prove the row is not actually lost: boot recovery reaches it precisely because it is
        // "submitted", and routes it to "unknown" for a non-idempotent adapter rather than never
        // seeing it again.
        const recovery = await recoverAfterRestart(...partitionArgs({ value: { ...{ store: realStore, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapters: () => fastAdapter({ submitIsIdempotent: false }), now: Date.now() } }, requiredKeys: ["store", "signer", "adapters"] }));
        expect(recovery.unknownCrashGap).toBe(1);
        expect((await realStore.get({ id: outcome.operationId }))?.status).toBe('unknown');
    });
});

describe('pollDueOperations', () => {
    const resolveContext = () => CTX;
    async function seedPolling(store: AsyncOperationStore, id = 'op-1', over: Record<string, unknown> = {}) {
        await store.create(...partitionArgs({ value: {
            id,
            providerId: 'imagerouter',
            routeKey: 'video',
            ownerRef: 'run-1',
            maxAttempts: 3,
            deadlineAt: Date.now() + 60000,
            nextPollAt: 0,
            state: { jobId: 'job-77' },
            ...over,
        }, requiredKeys: ["id", "providerId", "routeKey", "ownerRef", "maxAttempts", "deadlineAt"] }));
        await store.update({ id: id, patch: { status: 'polling' } });
    }
    it('completes an operation when the vendor reports the job finished', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seedPolling(store);
        const fetchImpl = vi.fn(async () => json({ status: 'completed', b64: Buffer.from('DONE').toString('base64') }));
        const stats = await pollDueOperations(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapters: () => fastAdapter(), resolveContext, leaseOwner: 'w1', leaseMs: 1000 } }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        const row = await store.get({ id: 'op-1' });
        expect(stats.completed).toBe(1);
        expect(row?.status).toBe('succeeded');
        expect(Buffer.from(row!.result!.bytesBase64, 'base64').toString()).toBe('DONE');
        expect(row?.leaseOwner).toBeNull();
    });
    it('re-resolves credentials on every poll tick, covering a token that expires mid-stream', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seedPolling(store);
        const keys = ['sk-first', 'sk-rotated'];
        let i = 0;
        const rotating = createBearerSigner({ resolve: () => ({ apiKey: keys[i++] ?? 'sk-rotated' }), missingCredentialMessage: 'no key' });
        const seen: string[] = [];
        const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => {
            seen.push((init.headers as Record<string, string>).authorization ?? '');
            return json({ status: 'pending' });
        });
        const deps = { store, signer: rotating, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch };
        const params = { adapters: () => fastAdapter(), resolveContext, leaseOwner: 'w1', leaseMs: 1000 };
        await pollDueOperations(...partitionArgs({ value: { ...deps, ...params }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        await store.update({ id: 'op-1', patch: { nextPollAt: 0 } });
        await pollDueOperations(...partitionArgs({ value: { ...deps, ...params }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        expect(seen).toEqual(['Bearer sk-first', 'Bearer sk-rotated']);
    });
    it('fails an operation that exhausts its attempt cap', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seedPolling(store, 'op-1', { maxAttempts: 2 });
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        const deps = { store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch };
        const params = { adapters: () => fastAdapter(), resolveContext, leaseOwner: 'w1', leaseMs: 1000 };
        for (let n = 0; n < 3; n += 1) {
            await store.update({ id: 'op-1', patch: { nextPollAt: 0 } });
            await pollDueOperations(...partitionArgs({ value: { ...deps, ...params }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        }
        const row = await store.get({ id: 'op-1' });
        expect(row?.status).toBe('failed');
        expect(row?.error?.code).toBe('ATTEMPTS_EXHAUSTED');
    });
    it('does not let a stale worker clobber a newer owner that reclaimed and advanced the row mid-poll', async () => {
        // Regression: `pollDueOperations`'s per-row `store.update()` calls carried no lease fence, so
        // a worker whose lease expired mid-flight (a slow vendor round trip past `leaseMs`) could still
        // overwrite whatever a worker that legitimately reclaimed the row had already written.
        const store = createInMemoryAsyncOperationStore();
        await seedPolling(store, 'op-1');
        const fetchImpl = vi.fn(async () => {
            // While worker A's poll request is "in flight", worker B reclaims the row (A's lease has
            // since expired in wall-clock terms) and durably records a NEWER poll outcome, then
            // releases its own lease — all before A's response ever comes back.
            await store.claimDue(...partitionArgs({ value: { now: Date.now() + 1000, leaseOwner: 'worker-B', leaseMs: 1000 }, requiredKeys: ["now", "leaseOwner", "leaseMs"] }));
            await store.update({ id: 'op-1', patch: { status: 'polling', attempts: 7, nextPollAt: 99999 } }, { options: { leaseOwner: 'worker-B' } });
            await store.releaseLease({ id: 'op-1', leaseOwner: 'worker-B' });
            return json({ status: 'pending' });
        });
        await pollDueOperations(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapters: () => fastAdapter(), resolveContext, leaseOwner: 'worker-A', leaseMs: 5 } }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        // Worker A's own write (attempts: 1, a fresh nextPollAt) must have been dropped as stale —
        // B's newer state must survive untouched.
        const row = await store.get({ id: 'op-1' });
        expect(row?.attempts).toBe(7);
        expect(row?.nextPollAt).toBe(99999);
    });
    it('marks an operation past its absolute deadline "unknown", never "failed"', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seedPolling(store, 'op-1', { deadlineAt: Date.now() - 1 });
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        const stats = await pollDueOperations(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapters: () => fastAdapter(), resolveContext, leaseOwner: 'w1', leaseMs: 1000 } }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        const row = await store.get({ id: 'op-1' });
        expect(stats.unknown).toBe(1);
        expect(row?.status).toBe('unknown');
        expect(row?.error?.code).toBe('DEADLINE_EXPIRED');
        // A blown deadline says nothing about whether the vendor did the work — so it must not
        // be reported as a clean failure, and must not have cost another vendor call.
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});

describe('crash recovery', () => {
    const resolveContext = () => CTX;
    it('resumes a polling operation after a kill -9 without re-charging the vendor', async () => {
        // One durable store across the "restart" — the row is the only thing that survives.
        const store = createInMemoryAsyncOperationStore();
        const submitCalls: string[] = [];
        const fetchImpl = vi.fn(async (url: string) => {
            submitCalls.push(url);
            if (url.endsWith('/submit'))
                return json({ id: 'job-77' });
            return json({ status: 'completed', b64: Buffer.from('RECOVERED').toString('base64') });
        });
        const outcome = await startOperation(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1', graceMs: 500 } }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        expect(outcome.done).toBe(false);
        // Worker A claims the row and is killed mid-poll: the lease is held by a process that no
        // longer exists, and nothing else about the row was ever in that process's memory.
        await store.update({ id: outcome.operationId, patch: { nextPollAt: 0 } });
        const leased = await store.claimDue(...partitionArgs({ value: { now: Date.now(), leaseOwner: 'worker-A-dead', leaseMs: 30000 }, requiredKeys: ["now", "leaseOwner", "leaseMs"] }));
        expect(leased).toHaveLength(1);
        const recovery = await recoverAfterRestart(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapters: () => fastAdapter(), now: Date.now() + 60000 } }, requiredKeys: ["store", "signer", "adapters"] }));
        expect(recovery.leasesReleased).toBe(1);
        await store.update({ id: outcome.operationId, patch: { nextPollAt: 0 } });
        const stats = await pollDueOperations(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch }, ...{ adapters: () => fastAdapter(), resolveContext, leaseOwner: 'worker-B', leaseMs: 1000 } }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        const row = await store.get({ id: outcome.operationId });
        expect(stats.completed).toBe(1);
        expect(row?.status).toBe('succeeded');
        expect(Buffer.from(row!.result!.bytesBase64, 'base64').toString()).toBe('RECOVERED');
        // The acceptance bar: no duplicate vendor charge.
        expect(submitCalls.filter((u) => u.endsWith('/submit'))).toHaveLength(1);
    });
    it('routes a crashed non-idempotent submit to "unknown" instead of blindly retrying it', async () => {
        const store = createInMemoryAsyncOperationStore();
        await store.create(...partitionArgs({ value: {
            id: 'orphan',
            providerId: 'imagerouter',
            routeKey: 'video',
            ownerRef: 'run-1',
            maxAttempts: 3,
            deadlineAt: Date.now() + 60000,
        }, requiredKeys: ["id", "providerId", "routeKey", "ownerRef", "maxAttempts", "deadlineAt"] }));
        const recovery = await recoverAfterRestart(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(async () => json({})) }, ...{ adapters: () => fastAdapter({ submitIsIdempotent: false }), now: Date.now() } }, requiredKeys: ["store", "signer", "adapters"] }));
        const row = await store.get({ id: 'orphan' });
        expect(recovery.unknownCrashGap).toBe(1);
        expect(row?.status).toBe('unknown');
        expect(row?.error?.code).toBe('CRASH_GAP_NOT_IDEMPOTENT');
    });
    it('leaves a crashed idempotent submit resubmittable rather than marking it unknown', async () => {
        const store = createInMemoryAsyncOperationStore();
        await store.create(...partitionArgs({ value: {
            id: 'orphan',
            providerId: 'imagerouter',
            routeKey: 'video',
            ownerRef: 'run-1',
            maxAttempts: 3,
            deadlineAt: Date.now() + 60000,
        }, requiredKeys: ["id", "providerId", "routeKey", "ownerRef", "maxAttempts", "deadlineAt"] }));
        const recovery = await recoverAfterRestart(...partitionArgs({ value: { ...{ store, signer, httpClient: testHttpClient(async () => json({})) }, ...{ adapters: () => fastAdapter({ submitIsIdempotent: true }), now: Date.now() } }, requiredKeys: ["store", "signer", "adapters"] }));
        expect(recovery.resubmittable).toEqual(['orphan']);
        expect((await store.get({ id: 'orphan' }))?.status).toBe('submitted');
    });
});

describe('pollDueOperations — per-row verdicts and bookkeeping', () => {
    const resolveContext = () => CTX;
    const T0 = 1_000_000;
    const KEYS = ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] as const;
    async function seed(store: AsyncOperationStore, over: Record<string, unknown> = {}) {
        const id = (over.id as string | undefined) ?? 'op-1';
        await store.create(...partitionArgs({ value: {
            id,
            providerId: 'imagerouter',
            routeKey: 'video',
            ownerRef: 'run-1',
            maxAttempts: 3,
            deadlineAt: T0 + 60_000,
            nextPollAt: 0,
            state: { jobId: 'job-77' },
            ...over,
        }, requiredKeys: ["id", "providerId", "routeKey", "ownerRef", "maxAttempts", "deadlineAt"] }));
        await store.update({ id, patch: { status: 'polling' } });
    }
    function poll(store: AsyncOperationStore, fetchImpl: ReturnType<typeof vi.fn>, over: { adapters?: () => PollingVendorAdapter | undefined; limit?: number; clock?: () => number } = {}) {
        return pollDueOperations(...partitionArgs({ value: {
            store,
            signer,
            httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch,
            adapters: over.adapters ?? (() => fastAdapter()),
            resolveContext,
            leaseOwner: 'w1',
            leaseMs: 1000,
            clock: over.clock ?? (() => T0),
            ...(over.limit !== undefined ? { limit: over.limit } : {}),
        }, requiredKeys: [...KEYS] }));
    }

    it('fails a row with no registered adapter (NO_ADAPTER) without calling the vendor, and releases its lease', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store);
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        const stats = await poll(store, fetchImpl, { adapters: () => undefined });
        const row = await store.get({ id: 'op-1' });
        expect(stats).toEqual({ claimed: 1, completed: 0, failed: 1, pending: 0, unknown: 0 });
        expect(row?.status).toBe('failed');
        expect(row?.error).toEqual({ message: 'no polling adapter registered for "imagerouter" / "video"', code: 'NO_ADAPTER' });
        expect(row?.attempts).toBe(0);
        expect(row?.leaseOwner).toBeNull();
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('records a vendor "failed" verdict with its code and bumps attempts', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store);
        const fetchImpl = vi.fn(async () => json({ status: 'x' }));
        const adapter = fastAdapter({ parsePollResponse: async () => ({ kind: 'failed', message: 'content policy', code: 'POLICY' }) });
        const stats = await poll(store, fetchImpl, { adapters: () => adapter });
        const row = await store.get({ id: 'op-1' });
        expect(stats).toEqual({ claimed: 1, completed: 0, failed: 1, pending: 0, unknown: 0 });
        expect(row?.status).toBe('failed');
        expect(row?.attempts).toBe(1);
        expect(row?.error).toEqual({ failure: { code: 'POLICY', vendorMessage: 'content policy' }, message: 'content policy', code: 'POLICY' });
    });

    it('records a vendor "failed" verdict without a code key when the adapter gives none', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store);
        const fetchImpl = vi.fn(async () => json({ status: 'failed', message: 'boom' }));
        await poll(store, fetchImpl);
        const row = await store.get({ id: 'op-1' });
        expect(row?.error).toEqual({ failure: { code: 'MEDIA_OPERATION_FAILED', vendorMessage: 'boom' }, message: 'boom' });
    });

    it('schedules a pending row at the adapter retryAfterMs from the tick time', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store);
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        const adapter = fastAdapter({ parsePollResponse: async () => ({ kind: 'pending', retryAfterMs: 750 }) });
        const stats = await poll(store, fetchImpl, { adapters: () => adapter });
        const row = await store.get({ id: 'op-1' });
        expect(stats).toEqual({ claimed: 1, completed: 0, failed: 0, pending: 1, unknown: 0 });
        expect(row?.status).toBe('polling');
        expect(row?.attempts).toBe(1);
        expect(row?.nextPollAt).toBe(T0 + 750);
    });

    it('schedules a pending row at the default poll interval when the adapter gives no retryAfterMs', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store);
        await poll(store, vi.fn(async () => json({ status: 'pending' })));
        expect((await store.get({ id: 'op-1' }))?.nextPollAt).toBe(T0 + 5_000);
    });

    it('keeps a row pollable on a transport failure, recording the error and re-reading the clock', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store);
        const fetchImpl = vi.fn(async () => {
            throw new Error('socket hang up');
        });
        const times = [T0, T0, T0 + 42];
        const stats = await poll(store, fetchImpl, { clock: () => times.shift() ?? T0 + 42 });
        const row = await store.get({ id: 'op-1' });
        expect(stats).toEqual({ claimed: 1, completed: 0, failed: 0, pending: 1, unknown: 0 });
        expect(row?.status).toBe('polling');
        expect(row?.attempts).toBe(1);
        expect(row?.nextPollAt).toBe(T0 + 42 + 5_000);
        expect(row?.error?.message).toContain('socket hang up');
        expect(row?.leaseOwner).toBeNull();
    });

    it('records a non-Error throw from the adapter as its string form', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store);
        const adapter = fastAdapter({
            parsePollResponse: async () => {
                // Deliberately a non-Error throw value — the shape toOperationError must stringify.
                throw 'plain string failure';
            },
        });
        await poll(store, vi.fn(async () => json({ status: 'pending' })), { adapters: () => adapter });
        expect((await store.get({ id: 'op-1' }))?.error).toEqual({ failure: { code: 'MEDIA_OPERATION_FAILED', vendorMessage: 'plain string failure' }, message: 'plain string failure' });
    });

    it('treats deadlineAt equal to the tick time as expired', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store, { deadlineAt: T0 });
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        const stats = await poll(store, fetchImpl);
        const row = await store.get({ id: 'op-1' });
        expect(stats.unknown).toBe(1);
        expect(row?.error).toEqual({ message: 'async operation passed its absolute deadline — vendor-side effect is undetermined', code: 'DEADLINE_EXPIRED' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('checks the deadline before the attempt cap', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store, { deadlineAt: T0 - 1, maxAttempts: 1 });
        await store.update({ id: 'op-1', patch: { attempts: 1 } });
        const stats = await poll(store, vi.fn(async () => json({ status: 'pending' })));
        expect(stats).toEqual({ claimed: 1, completed: 0, failed: 0, pending: 0, unknown: 1 });
    });

    it('fails a row whose attempts already equal its cap, without calling the vendor or the adapter lookup', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store, { maxAttempts: 2 });
        await store.update({ id: 'op-1', patch: { attempts: 2 } });
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        const adapters = vi.fn(() => fastAdapter());
        const stats = await poll(store, fetchImpl, { adapters });
        const row = await store.get({ id: 'op-1' });
        expect(stats).toEqual({ claimed: 1, completed: 0, failed: 1, pending: 0, unknown: 0 });
        expect(row?.error).toEqual({ message: 'async operation exhausted its 2 poll attempts without a terminal answer', code: 'ATTEMPTS_EXHAUSTED' });
        expect(row?.attempts).toBe(2);
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(adapters).not.toHaveBeenCalled();
    });

    it('still polls a row one attempt below its cap', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store, { maxAttempts: 2 });
        await store.update({ id: 'op-1', patch: { attempts: 1 } });
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        const stats = await poll(store, fetchImpl);
        expect(stats.pending).toBe(1);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('passes an empty state to the adapter when the row has none', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store, { state: null });
        const states: unknown[] = [];
        const adapter = fastAdapter({
            buildPollRequest: ({ state }) => {
                states.push(state);
                return { url: 'https://vendor.test/jobs/none', init: {}, meta: undefined };
            },
            parsePollResponse: async ({ state }) => {
                states.push(state);
                return { kind: 'pending' };
            },
        });
        await poll(store, vi.fn(async () => json({ status: 'pending' })), { adapters: () => adapter });
        expect(states).toEqual([{}, {}]);
    });

    it('forwards an explicit limit to claimDue, and omits the key when none is given', async () => {
        const base = createInMemoryAsyncOperationStore();
        const claims: Array<Record<string, unknown>> = [];
        const store: AsyncOperationStore = {
            ...base,
            claimDue: async (required, optional = {}) => {
                claims.push({ ...required, ...optional });
                return base.claimDue(required, optional);
            },
        };
        const fetchImpl = vi.fn(async () => json({ status: 'pending' }));
        await poll(store, fetchImpl, { limit: 7 });
        await poll(store, fetchImpl);
        expect(claims[0]).toEqual({ now: T0, leaseOwner: 'w1', leaseMs: 1000, limit: 7 });
        expect(claims[1]).toEqual({ now: T0, leaseOwner: 'w1', leaseMs: 1000 });
    });

    it('tallies each claimed row into exactly one bucket', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store, { id: 'op-done' });
        await seed(store, { id: 'op-late', deadlineAt: T0 - 1 });
        await seed(store, { id: 'op-orphan', routeKey: 'nope' });
        const fetchImpl = vi.fn(async () => json({ status: 'completed', b64: Buffer.from('OK').toString('base64') }));
        const stats = await poll(store, fetchImpl, { adapters: () => undefined });
        expect(stats.claimed).toBe(3);
        expect(stats.completed + stats.failed + stats.pending + stats.unknown).toBe(3);
        expect(stats.unknown).toBe(1);
        expect(stats.failed).toBe(2);
    });

    it('rewrites a row as "polling" (counted pending) when the deadline write itself throws', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seed(store, { deadlineAt: T0 - 1 });
        const flaky = withFlakyUpdate(store, 1);
        const stats = await poll(flaky, vi.fn(async () => json({ status: 'pending' })));
        const row = await store.get({ id: 'op-1' });
        expect(stats).toEqual({ claimed: 1, completed: 0, failed: 0, pending: 1, unknown: 0 });
        expect(row?.status).toBe('polling');
        expect(row?.error).toEqual({ failure: { code: 'MEDIA_OPERATION_FAILED', vendorMessage: 'transient store outage' }, message: 'transient store outage' });
    });

    it('propagates a releaseLease failure out of the tick', async () => {
        const base = createInMemoryAsyncOperationStore();
        await seed(base);
        const store: AsyncOperationStore = {
            ...base,
            releaseLease: async () => {
                throw new Error('release failed');
            },
        };
        await expect(poll(store, vi.fn(async () => json({ status: 'pending' })))).rejects.toThrow('release failed');
    });
});

describe('operation runtime — defaults and outbound threading', () => {
    const T0 = 1_000_000;
    async function seedOne(store: AsyncOperationStore) {
        await store.create(...partitionArgs({ value: {
            id: 'op-1', providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1',
            maxAttempts: 3, deadlineAt: T0 + 60_000, nextPollAt: 0, state: { jobId: 'j' },
        }, requiredKeys: ["id", "providerId", "routeKey", "ownerRef", "maxAttempts", "deadlineAt"] }));
        await store.update({ id: 'op-1', patch: { status: 'polling' } });
    }
    function capturingAdapter(seen: RenderContext[]): PollingVendorAdapter {
        return fastAdapter({
            parsePollResponse: async ({ ctx }) => {
                seen.push(ctx);
                return { kind: 'pending' };
            },
        });
    }

    it('threads allowPrivateNetwork and outboundMessages into the poll parser context', async () => {
        const store = createInMemoryAsyncOperationStore();
        await seedOne(store);
        const seen: RenderContext[] = [];
        const outboundMessages = { dispatcherRefused: 'custom dispatcher refusal' };
        await pollDueOperations(...partitionArgs({ value: {
            store, signer, httpClient: testHttpClient(vi.fn(async () => json({}))), guardedFetch: nodeMediaGuardedFetch, allowPrivateNetwork: false, outboundMessages,
            adapters: () => capturingAdapter(seen), resolveContext: () => CTX, leaseOwner: 'w1', leaseMs: 1000, clock: () => T0,
        }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        expect(seen[0]?.allowPrivateNetwork).toBe(false);
        expect(seen[0]?.outboundMessages).toBe(outboundMessages);
        expect(seen[0]?.httpClient).toBeDefined();
        expect(seen[0]?.guardedFetch).toBe(nodeMediaGuardedFetch);
    });

    it('refuses network I/O and records the failure without invoking the parser when no client is given', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => json({ status: 'pending' })));
        const store = createInMemoryAsyncOperationStore();
        await seedOne(store);
        const seen: RenderContext[] = [];
        await pollDueOperations(...partitionArgs({ value: {
            store, signer, adapters: () => capturingAdapter(seen), resolveContext: () => CTX, leaseOwner: 'w1', leaseMs: 1000, clock: () => T0,
        }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }));
        expect(seen).toHaveLength(0);
        expect((await store.get({ id: 'op-1' }))?.error?.message).toBe('Media outbound requires an injected guarded HttpClientPort');
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('waits on a fast vendor with the default grace window when graceMs is omitted', async () => {
        const store = createInMemoryAsyncOperationStore();
        const fetchImpl = vi.fn(async () => {
            await new Promise((r) => setTimeout(r, 30));
            return json({ b64: Buffer.from('OK').toString('base64') });
        });
        const outcome = await startOperation(...partitionArgs({ value: {
            store, signer, httpClient: testHttpClient(fetchImpl), guardedFetch: nodeMediaGuardedFetch,
            adapter: fastAdapter(), ctx: CTX, providerId: 'imagerouter', routeKey: 'video', ownerRef: 'run-1',
        }, requiredKeys: ["store", "signer", "adapter", "ctx", "providerId", "routeKey", "ownerRef"] }));
        expect(outcome.done).toBe(true);
    });

    it('recoverAfterRestart reads the injected clock when no explicit now is given', async () => {
        const base = createInMemoryAsyncOperationStore();
        const boots: number[] = [];
        const store: AsyncOperationStore = {
            ...base,
            reconcileOnBoot: async ({ now }) => {
                boots.push(now);
                return base.reconcileOnBoot({ now });
            },
        };
        await recoverAfterRestart(...partitionArgs({ value: { store, signer, adapters: () => fastAdapter(), clock: () => T0 }, requiredKeys: ["store", "signer", "adapters"] }));
        expect(boots).toEqual([T0]);
    });

    it('recoverAfterRestart falls back to Date.now when neither now nor a clock is given', async () => {
        const base = createInMemoryAsyncOperationStore();
        const boots: number[] = [];
        const store: AsyncOperationStore = {
            ...base,
            reconcileOnBoot: async ({ now }) => {
                boots.push(now);
                return base.reconcileOnBoot({ now });
            },
        };
        const before = Date.now();
        await recoverAfterRestart(...partitionArgs({ value: { store, signer, adapters: () => fastAdapter() }, requiredKeys: ["store", "signer", "adapters"] }));
        expect(boots[0]).toBeGreaterThanOrEqual(before);
        expect(boots[0]).toBeLessThanOrEqual(Date.now());
    });

    it('still releases the lease when even the retry write fails, then surfaces that write error', async () => {
        const base = createInMemoryAsyncOperationStore();
        await seedOne(base);
        const releases: string[] = [];
        const store: AsyncOperationStore = {
            ...withFlakyUpdate(base, Infinity),
            releaseLease: async (args) => {
                releases.push(args.id);
                return base.releaseLease(args);
            },
        };
        await expect(pollDueOperations(...partitionArgs({ value: {
            store, signer, httpClient: testHttpClient(vi.fn(async () => json({ status: 'pending' }))),
            adapters: () => fastAdapter(), resolveContext: () => CTX, leaseOwner: 'w1', leaseMs: 1000, clock: () => T0,
        }, requiredKeys: ["store", "signer", "adapters", "resolveContext", "leaseOwner", "leaseMs"] }))).rejects.toThrow('transient store outage');
        expect(releases).toEqual(['op-1']);
    });
});
