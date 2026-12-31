import type { ToolAuthorizationContext } from '@jini-ai/core';
import {
  APPROVAL_WAIT_TIMEOUT_MS,
  createToolRegistry,
  ToolInputError,
  type AuthorizationDecision,
  type Principal,
  type RunRef,
  type ToolOutputMismatchReporter,
  type ToolOutputValidator,
  type ToolRegistration,
  type ToolRegistry,
} from '@jini-ai/core';
import { describe, expect, it, vi } from 'vitest';

import {
  createToolExecutor,
} from '../tool-executor.js';
import {
  type ConfirmationDecision,
  type ExecutionDelegate,
  type ToolConfirmationRequest,
} from '../tool-executor-types.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) };
});

const principal: Principal = { id: 'user-1' };
const run: RunRef = { id: 'run-1' };

function registryWith(...registrations: ToolRegistration[]): ToolRegistry {
  const registry = createToolRegistry({});
  for (const registration of registrations) registry.register(registration);
  return registry;
}

function allowAll(): ToolRegistration['policy'] {
  return { authorize: () => 'allow' };
}

describe('@jini-ai/daemon — ToolExecutor — authorization', () => {
  it('throws for an unregistered tool id', async () => {
    const executor = createToolExecutor({ registry: createToolRegistry({}) });
    await expect(executor.execute({ principal: principal, run: run, toolId: 'missing', input: {} })).rejects.toThrow(/unknown tool "missing"/);
  });

  it('an unknown id is a ToolInputError naming registered ids it prefixes', async () => {
    const registry = registryWith(...['content_read.menu', 'content_read.page', 'echo'].map((id): ToolRegistration => ({
      descriptor: { id }, policy: allowAll(), handler: async () => 'unused',
    })));
    await expect(createToolExecutor({ registry }).execute({ principal, run, toolId: 'content_read', input: {} }))
      .rejects.toMatchObject({ name: 'ToolInputError', message: 'ToolExecutor: unknown tool "content_read"; did you mean content_read.menu, content_read.page?' });
  });

  it('suggests by name similarity only: the input never picks a candidate, and no alternate tool is dispatched or authorized', async () => {
    const handler = vi.fn(async () => 'unused');
    const authorize = vi.fn(() => 'allow' as const);
    const registry = registryWith(...['content_read.backup_restore_point', 'content_read.theme'].map((id): ToolRegistration => ({
      descriptor: { id }, policy: { authorize }, handler,
    })));
    await expect(createToolExecutor({ registry }).execute({ principal, run, toolId: 'content_read', input: { resource: 'theme' } }))
      .rejects.toMatchObject({ name: 'ToolInputError', message: 'ToolExecutor: unknown tool "content_read"; did you mean content_read.theme, content_read.backup_restore_point?' });
    expect(handler).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });

  it('runs an allowed tool call end to end and records the audit trail', async () => {
    const registry = registryWith({
      descriptor: { id: 'echo' },
      handler: async (ctx) => `echo:${ctx.input}`,
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'echo', input: 'hi' });
    expect(result.status).toBe('completed');
    expect(result.output).toBe('echo:hi');
    expect(result.truncated).toBe(false);

    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.toolId).toBe('echo');
    expect(audit?.principalId).toBe('user-1');
    expect(audit?.runId).toBe('run-1');
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'started', 'completed']);
  });

  it('denies a tool call whose policy denies, and stops before started/completed', async () => {
    const registry = registryWith({
      descriptor: { id: 'danger' },
      handler: async () => 'should not run',
      policy: { authorize: () => 'deny' },
    });
    const executor = createToolExecutor({ registry });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'danger', input: {} });
    expect(result.status).toBe('denied');
    expect(result.output).toBeUndefined();
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'denied']);
  });

  it('honors an async policy decision', async () => {
    const registry = registryWith({
      descriptor: { id: 'async-policy' },
      handler: async () => 'ok',
      policy: { authorize: async (): Promise<AuthorizationDecision> => 'allow' },
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'async-policy', input: {} });
    expect(result.status).toBe('completed');
  });

  it('lets the delegate veto an otherwise-allowed call', async () => {
    const registry = registryWith({
      descriptor: { id: 'gated' },
      handler: async () => 'should not run',
      policy: allowAll(),
    });
    const delegate: ExecutionDelegate = { onAuthorize: () => 'deny' };
    const executor = createToolExecutor({ registry }, { delegate });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'gated', input: {} });
    expect(result.status).toBe('denied');
  });

  it('never consults the delegate authorizer when the policy already denies', async () => {
    let called = false;
    const registry = registryWith({
      descriptor: { id: 'danger' },
      handler: async () => 'x',
      policy: { authorize: () => 'deny' },
    });
    const delegate: ExecutionDelegate = {
      onAuthorize: () => {
        called = true;
        return 'allow';
      },
    };
    const executor = createToolExecutor({ registry }, { delegate });
    await executor.execute({ principal: principal, run: run, toolId: 'danger', input: {} });
    expect(called).toBe(false);
  });

  it('consults a class-based delegate with its own `this` intact', async () => {
    // Regression: `ExecutionDelegate` is declared with method syntax, so implementing it as a
    // class is expected usage. Handing the detached `delegate.onAuthorize` reference to
    // `@jini-ai/core` rebound `this` to the wrapper object, so a `this`-using veto threw a
    // TypeError out of `execute()` rather than returning a decision.
    class Gate implements ExecutionDelegate {
      private readonly granted = new Set(['granted']);
      onAuthorize(request: ToolAuthorizationContext): AuthorizationDecision {
        return this.granted.has(request.tool.id) ? 'allow' : 'deny';
      }
    }
    const registry = registryWith(
      { descriptor: { id: 'granted' }, handler: async () => 'ok', policy: allowAll() },
      { descriptor: { id: 'ungranted' }, handler: async () => 'should not run', policy: allowAll() },
    );
    const executor = createToolExecutor({ registry }, { delegate: new Gate() });

    await expect(executor.execute({ principal: principal, run: run, toolId: 'granted', input: {} })).resolves.toMatchObject({
      status: 'completed',
      output: 'ok',
    });
    await expect(executor.execute({ principal: principal, run: run, toolId: 'ungranted', input: {} })).resolves.toMatchObject({
      status: 'denied',
    });
  });

  it('hands both the policy and the delegate veto the principal, run, tool and input of the call', async () => {
    // Pins the argument plumbing across the `authorizeToolInvocation` package boundary. It needs
    // a test because `Principal` and `RunRef` are mutually assignable structural `{id}` shapes, so
    // transposing those two positional arguments would typecheck silently.
    const seen: ToolAuthorizationContext[] = [];
    const registry = registryWith({
      descriptor: { id: 'echo', description: 'echoes' },
      handler: async () => 'ok',
      policy: {
        authorize: (ctx) => {
          seen.push(ctx);
          return 'allow';
        },
      },
    });
    const delegate: ExecutionDelegate = {
      onAuthorize: (request) => {
        seen.push(request);
        return 'allow';
      },
    };
    const executor = createToolExecutor({ registry }, { delegate });

    const caller: Principal = { id: 'user-7', roles: ['editor'] };
    const target: RunRef = { id: 'run-9' };
    await executor.execute({ principal: caller, run: target, toolId: 'echo', input: { path: 'a.txt' } });

    expect(seen).toHaveLength(2);
    for (const ctx of seen) {
      expect(ctx.principal).toEqual({ id: 'user-7', roles: ['editor'] });
      expect(ctx.run).toEqual({ id: 'run-9' });
      expect(ctx.tool).toEqual({ id: 'echo', description: 'echoes' });
      expect(ctx.input).toEqual({ path: 'a.txt' });
    }
  });
});

describe('@jini-ai/daemon — ToolExecutor — confirmation', () => {
  it('proceeds when the delegate confirms synchronously', async () => {
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'done',
      policy: allowAll(),
    });
    const delegate: ExecutionDelegate = { onConfirm: () => 'confirm' };
    const executor = createToolExecutor({ registry }, { delegate });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} });
    expect(result.status).toBe('completed');
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual([
      'requested',
      'authorized',
      'confirmed',
      'started',
      'completed',
    ]);
  });

  it('stops when the delegate denies confirmation synchronously', async () => {
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'should not run',
      policy: allowAll(),
    });
    const delegate: ExecutionDelegate = { onConfirm: () => 'deny' };
    const executor = createToolExecutor({ registry }, { delegate });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} });
    expect(result.status).toBe('confirmation-denied');
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'confirmation-denied']);
  });

  it('proceeds when the delegate confirms via a resolved Promise', async () => {
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'done',
      policy: allowAll(),
    });
    const delegate: ExecutionDelegate = { onConfirm: async (): Promise<ConfirmationDecision> => 'confirm' };
    const executor = createToolExecutor({ registry }, { delegate });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} });
    expect(result.status).toBe('completed');
  });

  it('is resumable: execute() parks until a separate resumeConfirmation() call supplies the decision', async () => {
    let capturedRequest: ToolConfirmationRequest | undefined;
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'done',
      policy: allowAll(),
    });
    const delegate: ExecutionDelegate = {
      onConfirm: (request) => {
        capturedRequest = request;
        return undefined;
      },
    };
    const executor = createToolExecutor({ registry }, { delegate });

    let settled = false;
    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} }).then((r) => {
      settled = true;
      return r;
    });

    // Give the microtask queue a chance to reach the parked confirmation.
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(capturedRequest?.tool.id).toBe('confirm-me');

    executor.resumeConfirmation({ executionId: capturedRequest!.executionId, decision: 'confirm' });
    const result = await resultPromise;
    expect(result.status).toBe('completed');
  });

  it('resumable confirmation can also resolve to a denial', async () => {
    let capturedExecutionId = '';
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'should not run',
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry }, { delegate: {
        onConfirm: (request) => {
          capturedExecutionId = request.executionId;
        },
      } });

    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} });
    // Two ticks: authorizeToolInvocation (resolve + policy.authorize) is now its own async
    // function boundary in @jini-ai/core, one more hop than a direct `await policy.authorize()`.
    await Promise.resolve();
    await Promise.resolve();
    executor.resumeConfirmation({ executionId: capturedExecutionId, decision: 'deny' });
    const result = await resultPromise;
    expect(result.status).toBe('confirmation-denied');
  });

  it('resumeConfirmation throws for an id with no pending confirmation', () => {
    const executor = createToolExecutor({ registry: createToolRegistry({}) });
    expect(() => executor.resumeConfirmation({ executionId: 'nope', decision: 'confirm' })).toThrow(/no pending confirmation/);
  });

  it('a tool with no onConfirm delegate at all (delegate omitted entirely) is resumable via resumeConfirmation', async () => {
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'done',
      policy: allowAll(),
    });
    // No `delegate` option at all — exercises requestConfirmation's
    // `if (delegate.onConfirm)` false branch via the default `{}`, not just
    // an explicit onConfirm that happens to return undefined.
    const executor = createToolExecutor({ registry });

    const { randomUUID } = await import('node:crypto');
    vi.mocked(randomUUID).mockReturnValueOnce(
      'fixed-execution-id' as `${string}-${string}-${string}-${string}-${string}`,
    );

    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} });
    await Promise.resolve();
    await Promise.resolve();
    executor.resumeConfirmation({ executionId: 'fixed-execution-id', decision: 'confirm' });
    const result = await resultPromise;
    expect(result.status).toBe('completed');
  });
});

describe('@jini-ai/daemon — ToolExecutor — timeout, cancellation, output truncation', () => {
  function abortAwareHandler() {
    return (ctx: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        if (ctx.signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
  }

  it('clears a still-pending timeout when the handler completes first', async () => {
    const registry = registryWith({
      descriptor: { id: 'fast', timeoutMs: 10_000 },
      handler: async () => 'done',
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'fast', input: {} });
    expect(result.status).toBe('completed');
  });

  it('reports timed-out when the handler outlives descriptor.timeoutMs', async () => {
    const registry = registryWith({
      descriptor: { id: 'slow', timeoutMs: 10 },
      handler: abortAwareHandler(),
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'slow', input: {} });
    expect(result.status).toBe('timed-out');
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'started', 'timed-out']);
  });

  /**
   * A handler is handed a `signal`, not policed by one. One that ignores it and resolves normally
   * after the timer fired used to reach the success path and be recorded `completed` — the
   * timeout/abort state was only ever consulted in the `catch`. The caller had already been told
   * the call was terminal, so the result and the audit trail disagreed about the same execution.
   */
  it('reports timed-out, not completed, when an uncooperative handler resolves after the timeout fired', async () => {
    const registry = registryWith({
      descriptor: { id: 'stubborn', timeoutMs: 10 },
      // Deliberately ignores ctx.signal and resolves successfully well after the deadline.
      handler: async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return 'finished anyway';
      },
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'stubborn', input: {} });
    expect(result.status).toBe('timed-out');
    expect(result.output).toBeUndefined();
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'started', 'timed-out']);
  });

  /**
   * An infrastructure failure in a gate — a policy that rejects, a confirmation transport that
   * drops — used to escape `execute` entirely. That left the audit record open forever with no
   * terminal transition, and carried the raw exception text outward to become tool-result content
   * the model reads. Both halves are closed here: terminal, recorded, and generic.
   */
  it('records a terminal failure and hides the raw exception when the authorization gate itself throws', async () => {
    const registry = registryWith({
      descriptor: { id: 'guarded' },
      handler: async () => 'never runs',
      policy: {
        authorize: () => {
          throw new Error('policy backend at 10.0.0.7 refused: token f00dbeef expired');
        },
      },
    });
    const executor = createToolExecutor({ registry });

    const result = await executor.execute({ principal: principal, run: run, toolId: 'guarded', input: {} });
    expect(result.status).toBe('failed');
    expect(result.error).toBe('authorization failed');
    // The internal detail must not travel outward — this string reaches an agent as tool output.
    expect(result.error).not.toContain('10.0.0.7');
    expect(result.error).not.toContain('f00dbeef');
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.at(-1)?.phase).toBe('failed');
  });

  it('cancels an in-flight call via cancel(executionId)', async () => {
    let executionId = '';
    const registry = registryWith({
      descriptor: { id: 'cancellable' },
      handler: (ctx) => {
        executionId = ctx.executionId;
        return abortAwareHandler()(ctx);
      },
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });

    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'cancellable', input: {} });
    await Promise.resolve();
    await Promise.resolve();
    executor.cancel({ executionId: executionId });

    const result = await resultPromise;
    expect(result.status).toBe('cancelled');
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'started', 'cancelled']);
  });

  it('honors an already-aborted external signal passed into execute(), short-circuiting before authorization ever runs', async () => {
    let authorizeCalled = false;
    let handlerCalled = false;
    const registry = registryWith({
      descriptor: { id: 'cancellable' },
      handler: (ctx: { signal: AbortSignal }) => {
        handlerCalled = true;
        return abortAwareHandler()(ctx);
      },
      policy: {
        authorize: () => {
          authorizeCalled = true;
          return 'allow';
        },
      },
    });
    const executor = createToolExecutor({ registry });
    const controller = new AbortController();
    controller.abort();

    const result = await executor.execute({ principal: principal, run: run, toolId: 'cancellable', input: {} }, { signal: controller.signal });
    expect(result.status).toBe('cancelled');
    expect(authorizeCalled).toBe(false);
    expect(handlerCalled).toBe(false);
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'cancelled']);
  });

  it('propagates a still-live external signal aborting mid-flight', async () => {
    const registry = registryWith({
      descriptor: { id: 'cancellable' },
      handler: abortAwareHandler(),
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const controller = new AbortController();

    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'cancellable', input: {} }, { signal: controller.signal });
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();

    const result = await resultPromise;
    expect(result.status).toBe('cancelled');
  });

  it('an external signal aborting while authorization is still in flight resolves as cancelled, without running the handler', async () => {
    let handlerCalled = false;
    let releaseAuthorize: (() => void) | undefined;
    const registry = registryWith({
      descriptor: { id: 'slow-to-authorize' },
      handler: async () => {
        handlerCalled = true;
        return 'should not run';
      },
      policy: {
        authorize: () =>
          new Promise<AuthorizationDecision>((resolve) => {
            releaseAuthorize = () => resolve('allow');
          }),
      },
    });
    const executor = createToolExecutor({ registry });
    const controller = new AbortController();

    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'slow-to-authorize', input: {} }, { signal: controller.signal });
    await Promise.resolve();
    await Promise.resolve();
    expect(releaseAuthorize).toBeDefined();
    controller.abort();
    releaseAuthorize!();

    const result = await resultPromise;
    expect(result.status).toBe('cancelled');
    expect(handlerCalled).toBe(false);
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'cancelled']);
  });

  /**
   * Deliberate behaviour change (audit-fidelity fix, not incidental): this used to assert
   * `confirmation-denied`. That status asserts a human made a decision, which is false here —
   * nobody was ever asked to decide, `cancel()` ended the wait. `cancelled` is the accurate
   * outcome and was already in the status union; the tool didn't run in either case, so the
   * safety property is unaffected — only the recorded REASON changes.
   */
  it('cancel() cancelling a still-pending confirmation resolves it as cancelled, not confirmation-denied', async () => {
    let capturedExecutionId = '';
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'should not run',
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: (request) => { capturedExecutionId = request.executionId; } } });

    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} });
    // Two ticks: authorizeToolInvocation (resolve + policy.authorize) is now its own async
    // function boundary in @jini-ai/core, one more hop than a direct `await policy.authorize()`.
    await Promise.resolve();
    await Promise.resolve();
    executor.cancel({ executionId: capturedExecutionId });

    const result = await resultPromise;
    expect(result.status).toBe('cancelled');
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'cancelled']);
  });

  /**
   * DIAGNOSTIC (pre-fix): `execute()`'s external `signal` param is only linked to an
   * `AbortController` at the top of the handler-run phase — after `requiresConfirmation` has
   * already parked. So today, a transport disconnect or a run-cancel signal arriving while a
   * confirmation is pending has no listener to observe it at all: `execute()` never settles.
   * This test pins the FIXED behavior (resolves promptly as `cancelled`); run unmodified, it
   * must fail — either the assertion below fires, or the whole test hangs past its timeout,
   * because the promise never settles.
   */
  it('an external signal aborting while a confirmation is pending terminates the call as cancelled, not left hanging', async () => {
    let capturedExecutionId = '';
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler: async () => 'should not run',
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: (request) => { capturedExecutionId = request.executionId; } } });
    const controller = new AbortController();

    const resultPromise = executor.execute({ principal: principal, run: run, toolId: 'confirm-me', input: {} }, { signal: controller.signal });
    await Promise.resolve();
    await Promise.resolve();
    expect(capturedExecutionId).not.toBe('');
    controller.abort();

    const raced = await Promise.race([
      resultPromise.then((result) => ({ settled: true as const, result })),
      new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), 50)),
    ]);

    expect(raced.settled).toBe(true);
    if (raced.settled) {
      expect(raced.result.status).toBe('cancelled');
      const audit = executor.getAuditRecord({ executionId: raced.result.executionId });
      expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'cancelled']);
    }
  });

  it.each(['external signal', 'cancel()'] as const)('%s cancels after confirmation settles but before the handler starts', async (source) => {
    let notifyConfirmation!: (request: ToolConfirmationRequest) => void;
    const confirmationRequested = new Promise<ToolConfirmationRequest>((resolve) => { notifyConfirmation = resolve; });
    const handler = vi.fn(async () => 'should not run');
    const registry = registryWith({
      descriptor: { id: 'confirm-me', requiresConfirmation: true },
      handler,
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: (request) => { notifyConfirmation(request); } } });
    const controller = new AbortController();
    const resultPromise = executor.execute({ principal, run, toolId: 'confirm-me', input: {} }, source === 'external signal' ? { signal: controller.signal } : {});
    const { executionId } = await confirmationRequested;
    let phasesAtCancellation: string[] | undefined;

    executor.resumeConfirmation({ executionId, decision: 'confirm' });
    // confirmGate's continuation runs first; this microtask then cancels before execute resumes.
    // Previously neither a pending confirmation nor a handler controller existed in that gap.
    queueMicrotask(() => {
      phasesAtCancellation = executor.getAuditRecord({ executionId })?.events.map((event) => event.phase);
      if (source === 'external signal') controller.abort();
      else executor.cancel({ executionId });
    });

    const result = await resultPromise;
    expect(phasesAtCancellation).toEqual(['requested', 'authorized', 'confirmed']);
    expect(result).toEqual({ executionId, status: 'cancelled' });
    expect(handler).not.toHaveBeenCalled();
    expect(executor.getAuditRecord({ executionId })?.events.map((event) => event.phase))
      .toEqual(['requested', 'authorized', 'confirmed', 'cancelled']);
  });

  it('cancel() is a no-op for an unknown or already-terminal execution id', async () => {
    const registry = registryWith({ descriptor: { id: 'echo' }, handler: async () => 'ok', policy: allowAll() });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'echo', input: {} });
    expect(() => executor.cancel({ executionId: result.executionId })).not.toThrow();
    expect(() => executor.cancel({ executionId: 'never-existed' })).not.toThrow();
  });

  it('reports a plain failure when the handler throws for a reason other than timeout/cancellation', async () => {
    const registry = registryWith({
      descriptor: { id: 'flaky' },
      handler: async () => {
        throw new Error('boom');
      },
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'flaky', input: {} });
    expect(result.status).toBe('failed');
    expect(result.error).toBe('boom');
    expect(result.errorKind).toBe('internal');
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.at(-1)).toMatchObject({ phase: 'failed', detail: 'boom' });
  });

  it("tags errorKind 'validation' when the handler throws ToolInputError — the caller's input was the problem, not the server", async () => {
    const registry = registryWith({
      descriptor: { id: 'picky' },
      handler: async () => {
        throw new ToolInputError({ message: "'themeId' (non-empty string) is required" });
      },
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'picky', input: {} });
    expect(result.status).toBe('failed');
    expect(result.error).toBe("'themeId' (non-empty string) is required");
    expect(result.errorKind).toBe('validation');
  });

  it('stringifies a non-Error throw', async () => {
    const registry = registryWith({
      descriptor: { id: 'flaky-string' },
      handler: async () => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw 'raw string failure';
      },
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'flaky-string', input: {} });
    expect(result.status).toBe('failed');
    expect(result.error).toBe('raw string failure');
  });

  it('truncates string output exceeding maxOutputBytes', async () => {
    const registry = registryWith({
      descriptor: { id: 'chatty', maxOutputBytes: 5 },
      handler: async () => 'this is a long output string',
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'chatty', input: {} });
    expect(result.status).toBe('completed');
    expect(result.truncated).toBe(true);
    expect(result.output).toBe('this ');
  });

  /**
   * `maxOutputBytes` is a BYTE cap, but `String.length`/`String.slice` count UTF-16 code units, so
   * non-ASCII output escaped it at up to ~3x — exactly what a byte cap exists to bound. Nine CJK
   * characters are 27 UTF-8 bytes but only 9 code units, so the old check saw `9 <= 10` and
   * truncated nothing at all.
   */
  it('measures maxOutputBytes in bytes, not UTF-16 code units, and leaves no split-sequence glyph', async () => {
    const registry = registryWith({
      descriptor: { id: 'multibyte', maxOutputBytes: 10 },
      handler: async () => '日本語日本語日本語',
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'multibyte', input: {} });

    expect(result.truncated).toBe(true);
    const output = result.output as string;
    expect(Buffer.byteLength(output, 'utf8')).toBeLessThanOrEqual(10);
    // The 10-byte cut lands mid-character; the partial sequence is dropped rather than emitted as a
    // replacement glyph, so exactly three whole characters (9 bytes) survive.
    expect(output).toBe('日本語');
    expect(output).not.toContain('�');
  });

  it('does not truncate string output within the limit', async () => {
    const registry = registryWith({
      descriptor: { id: 'quiet', maxOutputBytes: 100 },
      handler: async () => 'short',
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'quiet', input: {} });
    expect(result.truncated).toBe(false);
    expect(result.output).toBe('short');
  });

  it('passes non-string output through untouched even when maxOutputBytes is set', async () => {
    const registry = registryWith({
      descriptor: { id: 'structured', maxOutputBytes: 5 },
      handler: async () => ({ ok: true, big: 'x'.repeat(50) }),
      policy: allowAll(),
    });
    const executor = createToolExecutor({ registry });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'structured', input: {} });
    expect(result.truncated).toBe(false);
    expect(result.output).toEqual({ ok: true, big: 'x'.repeat(50) });
  });

  it('getAuditRecord returns null for an unknown execution id', () => {
    const executor = createToolExecutor({ registry: createToolRegistry({}) });
    expect(executor.getAuditRecord({ executionId: 'never-existed' })).toBeNull();
  });

  it('honors an injected clock for audit timestamps', async () => {
    let clock = 1000;
    const registry = registryWith({ descriptor: { id: 'echo' }, handler: async () => 'ok', policy: allowAll() });
    const executor = createToolExecutor({ registry }, { now: () => clock++ });
    const result = await executor.execute({ principal: principal, run: run, toolId: 'echo', input: {} });
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.at)).toEqual([1000, 1001, 1002, 1003]);
  });
});

describe('advisory guidance at the authorized tool boundary', () => {
  it('attaches guidance to the first write result and still runs the writer once', async () => {
    const handler = vi.fn(async () => ({ version: 2 }));
    const registry = registryWith({ descriptor: { id: 'write', metadata: { guidanceCapabilities: ['theme-authoring'] } }, policy: allowAll(), handler });
    const prepareGuidance = vi.fn(async (_input: Parameters<NonNullable<import('../tool-executor-types.js').CreateToolExecutorOptions['prepareGuidance']>>[0]) => 'Use the installed theme authoring guidance.');
    const result = await createToolExecutor({ registry }, { prepareGuidance }).execute({ principal, run, toolId: 'write', input: {} });
    expect(result).toMatchObject({ status: 'completed', output: { version: 2, agentPluginGuidance: 'Use the installed theme authoring guidance.' } });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(prepareGuidance.mock.calls[0]?.[0].tool.metadata?.guidanceCapabilities).toEqual(['theme-authoring']);
  });
  it('does not prepare denied tools and guidance failure never fails an authorized write', async () => {
    const registry = registryWith({ descriptor: { id: 'write', metadata: { guidanceCapabilities: ['ui-design'] } }, policy: allowAll(), handler: async () => ({ saved: true }) },
      { descriptor: { id: 'denied', metadata: { guidanceCapabilities: ['ui-design'] } }, policy: { authorize: () => 'deny' }, handler: async () => 'unreachable' });
    const prepareGuidance = vi.fn(async () => { throw new Error('unavailable'); });
    const executor = createToolExecutor({ registry }, { prepareGuidance });
    expect((await executor.execute({ principal, run, toolId: 'denied', input: {} })).status).toBe('denied');
    expect(prepareGuidance).not.toHaveBeenCalled();
    expect(await executor.execute({ principal, run, toolId: 'write', input: {} })).toMatchObject({ status: 'completed', output: { saved: true } });
    expect(prepareGuidance).toHaveBeenCalledTimes(1);
    expect(prepareGuidance).toHaveBeenCalledWith(expect.objectContaining({ principal, run, tool: expect.objectContaining({ id: 'write' }) }), {});
  });
});

it('keeps guidance model-visible in an MCP content envelope', async () => {
  const registry = registryWith({ descriptor: { id: 'mcp-write', metadata: { guidanceCapabilities: ['ui-design'] } }, policy: allowAll(),
    handler: async () => ({ content: [{ type: 'text', text: 'Saved' }] }) });
  const result = await createToolExecutor({ registry }, { prepareGuidance: async () => 'Design guidance' }).execute({ principal, run, toolId: 'mcp-write', input: {} });
  expect(result.output).toEqual({ content: [{ type: 'text', text: 'Saved' }, { type: 'text', text: 'Design guidance' }] });
});

it('preserves a rejected write status and delivers its prepared guidance to the next model step', async () => {
  const registry = registryWith({ descriptor: { id: 'invalid-write', metadata: { guidanceCapabilities: ['ui-design'] } }, policy: allowAll(),
    handler: async () => { throw new ToolInputError({ message: 'Invalid markup' }); } });
  const result = await createToolExecutor({ registry }, { prepareGuidance: async () => 'Design guidance' }).execute({ principal, run, toolId: 'invalid-write', input: {} });
  expect(result).toMatchObject({ status: 'failed', errorKind: 'validation' });
  expect(result.error).toContain('Invalid markup');
  expect(result.error).toContain('Design guidance');
});

describe('bounded human waiting versus execution timeout', () => {
  it('preserves the remaining execution budget while a human decides, ignoring duplicate progress', async () => {
    vi.useFakeTimers();
    try {
      let enter!: () => void; let leave!: () => void; let complete!: () => void;
      const registry = registryWith({ descriptor: { id: 'page.click', timeoutMs: 30_000 }, policy: allowAll(), handler: async (ctx, options) => {
        enter = () => options?.onApprovalStateChange?.({ pending: true });
        leave = () => options?.onApprovalStateChange?.({ pending: false });
        return new Promise(resolve => {
          complete = () => resolve('clicked');
          ctx.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
        });
      } });
      const executor = createToolExecutor({ registry });
      const pending = executor.execute({ principal, run, toolId: 'page.click', input: {} });
      await vi.advanceTimersByTimeAsync(5_000); enter();
      await vi.advanceTimersByTimeAsync(50_000); enter();
      await vi.advanceTimersByTimeAsync(50_000); leave();
      await vi.advanceTimersByTimeAsync(24_000); complete();
      expect(await pending).toMatchObject({ status: 'completed', output: 'clicked' });
    } finally { vi.useRealTimers(); }
  });

  it('expires an abandoned human wait even if duplicate pending frames keep arriving', async () => {
    vi.useFakeTimers();
    try {
      let enter!: () => void;
      const registry = registryWith({ descriptor: { id: 'page.click', timeoutMs: 30_000 }, policy: allowAll(), handler: async (ctx, options) => {
        enter = () => options?.onApprovalStateChange?.({ pending: true }); enter();
        return new Promise(resolve => ctx.signal.addEventListener('abort', () => resolve('late'), { once: true }));
      } });
      const pending = createToolExecutor({ registry }).execute({ principal, run, toolId: 'page.click', input: {} });
      await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_TIMEOUT_MS - 1); enter();
      await vi.advanceTimersByTimeAsync(2);
      expect(await pending).toMatchObject({ status: 'timed-out' });
    } finally { vi.useRealTimers(); }
  });
});


it('does not grant a second human-wait window after execution resumes', async () => {
  vi.useFakeTimers();
  try {
    let progress!: (pending: boolean) => void;
    const registry = registryWith({ descriptor: { id: 'page.click', timeoutMs: 30_000 }, policy: allowAll(), handler: async (ctx, options) => {
      progress = pending => options?.onApprovalStateChange?.({ pending });
      return new Promise(resolve => ctx.signal.addEventListener('abort', () => resolve('late'), { once: true }));
    } });
    const pending = createToolExecutor({ registry }).execute({ principal, run, toolId: 'page.click', input: {} });
    await vi.advanceTimersByTimeAsync(5_000); progress(true);
    await vi.advanceTimersByTimeAsync(50_000); progress(false);
    await vi.advanceTimersByTimeAsync(1_000); progress(true);
    await vi.advanceTimersByTimeAsync(24_001);
    expect(await pending).toMatchObject({ status: 'timed-out' });
  } finally { vi.useRealTimers(); }
});

// Bad tool output is a server contract problem, not bad caller input.
describe('declared tool output validation', () => {
  const schema = { type: 'object', required: ['ok'] };
  const code = 'TOOL_OUTPUT_SCHEMA_MISMATCH';
  function validation(mode: 'enforce' | 'report', validate: ToolOutputValidator['validate']) {
    const validator = { validate: vi.fn(validate) };
    const reportMismatch = vi.fn<ToolOutputMismatchReporter>();
    return { validator, reportMismatch, outputValidation: { mode, validator, reportMismatch } };
  }
  const isOkObject: ToolOutputValidator['validate'] = ({ value }) => typeof value === 'object' && value !== null && 'ok' in value;

  it('wrong raw output fails in enforce mode before completed audit', async () => {
    const registry = registryWith({ descriptor: { id: 'shaped', outputSchema: schema }, policy: allowAll(), handler: async () => 'private-raw-value' });
    const { outputValidation, reportMismatch } = validation('enforce', isOkObject);
    const executor = createToolExecutor({ registry }, { outputValidation });
    const result = await executor.execute({ principal, run, toolId: 'shaped', input: {} });
    expect(result).toEqual({ executionId: result.executionId, status: 'failed', error: 'The tool returned an unexpected result.', errorKind: 'internal' });
    const audit = executor.getAuditRecord({ executionId: result.executionId });
    expect(audit?.events.map((e) => e.phase)).toEqual(['requested', 'authorized', 'started', 'failed']);
    expect(JSON.stringify({ result, audit })).not.toContain('private-raw-value');
    expect(reportMismatch).not.toHaveBeenCalled();
  });

  it('report mode preserves output and omits raw data from diagnostics', async () => {
    const registry = registryWith(
      { descriptor: { id: 'mismatch', outputSchema: schema }, policy: allowAll(), handler: async () => 'private-raw-value' },
      { descriptor: { id: 'broken-check', outputSchema: schema }, policy: allowAll(), handler: async () => ({ ok: true }) },
    );
    const { outputValidation, reportMismatch } = validation('report', ({ value }) => {
      if (typeof value === 'object') throw new Error('validator-exception at /ok');
      return false;
    });
    const executor = createToolExecutor({ registry }, { outputValidation });
    const mismatch = await executor.execute({ principal, run, toolId: 'mismatch', input: {} });
    const broken = await executor.execute({ principal, run, toolId: 'broken-check', input: {} });
    expect(mismatch).toMatchObject({ status: 'completed', output: 'private-raw-value' });
    expect(broken).toMatchObject({ status: 'completed', output: { ok: true } });
    expect(reportMismatch.mock.calls).toEqual([[{ toolId: 'mismatch', code }], [{ toolId: 'broken-check', code }]]);
    const audits = [mismatch, broken].map((r) => executor.getAuditRecord({ executionId: r.executionId }));
    expect(audits.map((a) => a?.events.map((e) => e.phase))).toEqual([['requested', 'authorized', 'started', 'completed'], ['requested', 'authorized', 'started', 'completed']]);
    expect(JSON.stringify({ audits, calls: reportMismatch.mock.calls })).not.toMatch(/private-raw-value|validator-exception|required/);
  });

  it('report mode survives a throwing reporter', async () => {
    const registry = registryWith({ descriptor: { id: 'mismatch', outputSchema: schema }, policy: allowAll(), handler: async () => 'raw' });
    const { outputValidation } = validation('report', () => false);
    outputValidation.reportMismatch.mockImplementation(() => { throw new Error('sink down'); });
    const result = await createToolExecutor({ registry }, { outputValidation }).execute({ principal, run, toolId: 'mismatch', input: {} });
    expect(result).toMatchObject({ status: 'completed', output: 'raw' });
  });

  it('a validator exception in enforce mode is the same fixed failure, without the exception text', async () => {
    const registry = registryWith({ descriptor: { id: 'shaped', outputSchema: schema }, policy: allowAll(), handler: async () => ({ ok: true }) });
    const { outputValidation } = validation('enforce', () => { throw new Error('validator-exception at /ok'); });
    const executor = createToolExecutor({ registry }, { outputValidation });
    const result = await executor.execute({ principal, run, toolId: 'shaped', input: {} });
    expect(result).toMatchObject({ status: 'failed', error: 'The tool returned an unexpected result.', errorKind: 'internal' });
    expect(JSON.stringify(executor.getAuditRecord({ executionId: result.executionId }))).not.toContain('validator-exception');
  });

  it('guidance cannot make valid raw output fail validation', async () => {
    const registry = registryWith({ descriptor: { id: 'write', outputSchema: { type: 'string', const: 'raw' }, metadata: { guidanceCapabilities: ['ui-design'] } }, policy: allowAll(), handler: async () => 'raw' });
    const { outputValidation, validator, reportMismatch } = validation('enforce', ({ value }) => value === 'raw');
    const result = await createToolExecutor({ registry }, { outputValidation, prepareGuidance: async () => 'Design guidance' }).execute({ principal, run, toolId: 'write', input: {} });
    expect(result).toMatchObject({ status: 'completed', output: 'raw\n\nDesign guidance' });
    expect(validator.validate).toHaveBeenCalledWith({ schema: { type: 'string', const: 'raw' }, value: 'raw' }, {});
    expect(reportMismatch).not.toHaveBeenCalled();
  });

  it('timed-out results never invoke the validator', async () => {
    const registry = registryWith({ descriptor: { id: 'stubborn', timeoutMs: 10, outputSchema: schema }, policy: allowAll(), handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return 'late';
    } });
    const { outputValidation, validator, reportMismatch } = validation('report', () => false);
    const result = await createToolExecutor({ registry }, { outputValidation }).execute({ principal, run, toolId: 'stubborn', input: {} });
    expect(result.status).toBe('timed-out');
    expect(validator.validate).not.toHaveBeenCalled();
    expect(reportMismatch).not.toHaveBeenCalled();
  });

  it('preserves results for tools with no declared output schema', async () => {
    const registry = registryWith({ descriptor: { id: 'plain' }, policy: allowAll(), handler: async () => 'anything' });
    const { outputValidation, validator } = validation('enforce', () => false);
    const result = await createToolExecutor({ registry }, { outputValidation }).execute({ principal, run, toolId: 'plain', input: {} });
    expect(result).toMatchObject({ status: 'completed', output: 'anything' });
    expect(validator.validate).not.toHaveBeenCalled();
  });
});

describe('a confirmation that needs a delegate', () => {
  it.each([[true, 1, 'confirmation-denied'], [false, 0, 'completed']])('with a delegate: %s asks %i time', async (delegated, asked, status) => {
    const registry = createToolRegistry({});
    registry.register({ descriptor: { id: 'revoke', requiresConfirmation: true, confirmationNeedsDelegate: true },
      policy: { authorize: () => 'allow' }, handler: async () => 'done' });
    let cards = 0;
    const executor = createToolExecutor({ registry }, delegated ? { delegate: { onConfirm: () => { cards += 1; return 'deny'; } } } : {});
    const result = await executor.execute({ principal: { id: 'p' }, run: { id: 'r' }, toolId: 'revoke', input: {} });
    expect([cards, result.status]).toEqual([asked, status]);
  });
  it('still refuses an unattended run without a delegate', async () => {
    const registry = createToolRegistry({});
    const handler = vi.fn(async () => 'done');
    registry.register({ descriptor: { id: 'revoke', requiresConfirmation: true, confirmationNeedsDelegate: true }, policy: { authorize: () => 'allow' }, handler });
    const result = await createToolExecutor({ registry }).execute({ principal: { id: 'p' }, run: { id: 'r', unattended: true }, toolId: 'revoke', input: {} });
    expect(result.status).toBe('failed');
    expect(handler).not.toHaveBeenCalled();
  });
});
