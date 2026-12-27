import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { createReporterRouteInternalError } from '@jini-ai/http-kit';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import { createToolRegistry } from '@jini-ai/core';
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalTestOrigin } from './fixtures/local-origin.js';

import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';
import { createToolExecutor } from '../../tool-executor.js';
import { createFrontendControl as createControl } from '../frontend-control.js';
import { denyAllFrontendCapabilityPolicy } from '../../frontend-capability-tools.js';

/** The host's timer: nothing in these tests waits for a session TTL, so a timer that never fires is the honest fake. */
const NO_TIMER = (): { cancel(): void } => ({ cancel: () => undefined });

/** `createFrontendControl` with the host's timer supplied, which every caller must do. */
const createFrontendControl: (required: Omit<Parameters<typeof createControl>[0], 'setTimer'>, optional?: Parameters<typeof createControl>[1]) => ReturnType<typeof createControl> =
  (required, optional = {}) => createControl({ ...required, setTimer: NO_TIMER }, optional);

const PAGE_CLICK = { id: 'page.click', description: 'Activate one control.' } as const;
const PAGE_FILL = { id: 'page.fill', description: 'Type into one field.' } as const;
const ALLOW_ALL = { authorize: (): 'allow' => 'allow' };

/** Only the two members `bindOnStarted` actually uses. */
function fakeLifecycle(terminal: Promise<unknown> = new Promise(() => undefined)) {
  return { waitForTerminal: vi.fn(() => terminal) } as never;
}

function startContext(runId: string, contextRef: string, lifecycle = fakeLifecycle()) {
  return { request: { contextRef }, run: { id: runId }, lifecycle } as never;
}

describe('createFrontendControl', () => {
  const servers: Server[] = [];
  const controllers: AbortController[] = [];
  afterEach(() => {
    // Assertions can fail before surface.close(); teardown must still release every stream.
    for (const controller of controllers.splice(0)) controller.abort();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });

  /** Mounts the bundle's own routes — the only route to the registry a host is given. */
  async function listen(control: ReturnType<typeof createFrontendControl>): Promise<string> {
    const app = express();
    app.use(express.json());
    const { adapter, portRef: resolvedPortRef } = createLocalTestOrigin();
    const dispatcher = createNodeDispatcher({}, { expressCompatible: true });
    const errors = adapter.errors ?? createRouteTestErrors().errors;
    for (const route of control.routes({ host: { ...fakeDaemonRouteHost(), context: { ...adapter, errors }, reportInternalError: createReporterRouteInternalError({ reporter: errors.reporter }) } })) dispatcher.server.route(route);
    app.use((req, res, next) => { void dispatcher.handle({ incoming: req, out: res }, { next, parsedBody: (req as { body?: unknown }).body, locals: res.locals }); });
    const server = await new Promise<Server>((resolve, reject) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
      s.once('error', reject);
    });
    servers.push(server);
    resolvedPortRef.current = (server.address() as AddressInfo).port;
    return `http://127.0.0.1:${resolvedPortRef.current}`;
  }

  /** Opens a surface and reads the `attached` event off the stream. */
  async function attachSurface(base: string, capability: string): Promise<{
    sessionId: string;
    bindToken: string;
    next: () => Promise<Record<string, unknown>>;
    close: () => void;
  }> {
    const controller = new AbortController();
    controllers.push(controller);
    const response = await fetch(
      `${base}/api/frontend-sessions/stream?capability=${encodeURIComponent(capability)}`,
      { signal: controller.signal },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const next = async (): Promise<Record<string, unknown>> => {
      for (; ;) {
        const { value, done } = await reader.read();
        // EOF reads resolve immediately; looping there starves even Vitest's timeout timer.
        if (done) throw new Error('frontend session stream ended before the next event');
        const line = decoder.decode(value).split('\n').find((l) => l.startsWith('data: '));
        if (line) return JSON.parse(line.slice('data: '.length)) as Record<string, unknown>;
      }
    };
    const attached = await next();
    return {
      sessionId: String(attached.sessionId),
      bindToken: String(attached.bindToken),
      next,
      close: () => controller.abort(),
    };
  }

  describe('what a host is given', () => {
    it('exposes only the extension, the registrations, the owner-checked begin, the run/request bind hooks and the attached-session check', () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => undefined });

      expect(Object.keys(control).sort()).toEqual(['advertisesTool', 'begin', 'bindOnStarted', 'bindRequest', 'hasAttachedSession', 'routes', 'toolRegistrations']);
    });

    // The registry's invoke() drives a real user's screen with no policy, confirmation, timeout or
    // audit. It is safe only because a gated ToolHandler is the one thing that can reach it.
    it('never hands back the registry, so a host cannot reach an ungated invoke', () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => undefined });

      for (const value of Object.values(control)) {
        expect(value).not.toHaveProperty('invoke');
        expect(value).not.toHaveProperty('bindRunByToken');
      }
    });

    it('produces gated registrations in manifest order, followed by the daemon page batch tool', () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK, PAGE_FILL], resolveBindToken: () => undefined });

      expect(control.toolRegistrations.map((r) => r.descriptor.id)).toEqual(['page.click', 'page.fill', 'page.batch']);
      // With no live bound tab there is nothing to act on, whatever the policy says.
      expect(control.toolRegistrations[0]?.policy.authorize({} as never)).toBe('deny');
    });

    it('keeps the per-step timeout and passes the host\'s output bound to every descriptor', () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK, PAGE_FILL], resolveBindToken: () => undefined }, { policy: ALLOW_ALL, maxOutputBytes: 4_096 });

      for (const registration of control.toolRegistrations) {
        expect(registration.descriptor.timeoutMs).toBe(registration.descriptor.id === 'page.batch' ? undefined : 30_000);
        expect(registration.descriptor.maxOutputBytes).toBe(4_096);
      }
    });
  });

  describe('binding a run to the surface that started it', () => {
    it('routes a tool call to the surface whose token the run carried', async () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: ({ request }) => request.contextRef }, { policy: ALLOW_ALL });
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');

      control.bindOnStarted(startContext('run-1', surface.bindToken));

      const pending = control.toolRegistrations[0]!.handler({
        executionId: 'e', principal: { id: 'p' }, run: { id: 'run-1' },
        input: { element: 'save' }, signal: new AbortController().signal,
      } as never);

      const invocation = await surface.next();
      expect(invocation).toMatchObject({
        type: 'invocation', capabilityId: 'page.click', input: { element: 'save' },
      });

      await fetch(`${base}/api/frontend-sessions/${surface.sessionId}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify({ invocationId: invocation.invocationId, ok: true, output: { clicked: true } }),
      });
      await expect(pending).resolves.toEqual({ clicked: true });
      surface.close();
    });

    it('binds a daemon run to its authenticated session owner', async () => {
      const owner = { workspaceId: 'workspace', principalId: 'human', tabId: 'tab' };
      const onBindError = vi.fn();
      const control = createFrontendControl({ capabilities: [PAGE_CLICK],
        resolveBindToken: ({ request }) => request.contextRef,
        resolveBindOwner: () => owner,
        session: { resolveOwner: async () => owner },
      }, { policy: ALLOW_ALL, onBindError });
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');
      control.bindOnStarted(startContext('scoped-run', surface.bindToken));
      expect(onBindError).not.toHaveBeenCalled();
      const pending = control.toolRegistrations[0]!.handler({ executionId: 'e', principal: { id: 'human' },
        run: { id: 'scoped-run' }, input: { handle: 'save' }, signal: new AbortController().signal } as never);
      const invocation = await surface.next();
      await fetch(`${base}/api/frontend-sessions/${surface.sessionId}/responses`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-frontend-bind-token': surface.bindToken },
        body: JSON.stringify({ invocationId: invocation.invocationId, ok: true, output: { clicked: true } }),
      });
      await expect(pending).resolves.toEqual({ clicked: true });
      surface.close();
    });

    it('binds nothing when the run has no originating surface', () => {
      const onBindError = vi.fn();
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => undefined }, { onBindError });

      // A CLI-started run is the normal case for this, not an error.
      expect(() => control.bindOnStarted(startContext('run-1', 'ignored'))).not.toThrow();
      expect(onBindError).not.toHaveBeenCalled();
    });

    // A run that cannot reach a page is degraded, not invalid. Killing it would turn one missing
    // optional channel into no session at all.
    it('reports a bad token without failing the run', () => {
      const onBindError = vi.fn();
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => 'never-issued' }, { onBindError });

      expect(() => control.bindOnStarted(startContext('run-1', 'x'))).not.toThrow();
      expect(onBindError).toHaveBeenCalledWith({
        runId: 'run-1',
        error: expect.objectContaining({ message: expect.stringContaining('unknown or expired bind token') }),
      });
    });

    // `RunStartHandler` throwing is not a no-op: `@jini-ai/http-kit`'s run-start route catches it,
    // marks the run `failed` and answers 500. So anything that can throw inside this hook can turn
    // the documented "degraded, not failed" outcome into exactly the killed run it promises not to
    // cause — including the host's own `resolveBindToken`, which reads an opaque host blob.
    it("reports a throwing resolveBindToken without failing the run", () => {
      const onBindError = vi.fn();
      const control = createFrontendControl({
        capabilities: [PAGE_CLICK], resolveBindToken: () => {
          throw new Error('contextRef was not the JSON this host expected');
        }
      }, { onBindError });

      expect(() => control.bindOnStarted(startContext('run-1', 'x'))).not.toThrow();
      expect(onBindError).toHaveBeenCalledWith({
        runId: 'run-1',
        error: expect.objectContaining({ message: expect.stringContaining('contextRef was not the JSON') }),
      });
    });

    it('does not let the bind-error sink itself fail the run', () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => 'never-issued' }, {
        onBindError: () => {
          throw new Error('the host sink exploded');
        }
      });

      expect(() => control.bindOnStarted(startContext('run-1', 'x'))).not.toThrow();
    });

    it('falls back to console.error when the host supplies no bind-error sink', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => 'never-issued' });

      control.bindOnStarted(startContext('run-1', 'x'));

      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('could not bind run "run-1"'),
        'Error',
      );
      consoleError.mockRestore();
    });

    it('releases the binding when the run reaches a terminal state', async () => {
      let finish: (value: unknown) => void = () => undefined;
      const terminal = new Promise((resolve) => { finish = resolve; });
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: ({ request }) => request.contextRef }, { policy: ALLOW_ALL });
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');

      control.bindOnStarted(startContext('run-1', surface.bindToken, fakeLifecycle(terminal)));
      finish({ id: 'run-1', state: 'succeeded' });
      await terminal;
      await new Promise((resolve) => setImmediate(resolve));

      // The binding is gone, so a later call fails closed instead of reaching a stale surface.
      await expect(control.toolRegistrations[0]!.handler({
        executionId: 'e', principal: { id: 'p' }, run: { id: 'run-1' },
        input: {}, signal: new AbortController().signal,
      } as never)).rejects.toThrow(/no frontend is bound/);
      surface.close();
    });

    it('releases the binding even when waiting for terminal rejects', async () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: ({ request }) => request.contextRef }, { policy: ALLOW_ALL });
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');
      const rejected = Promise.reject(new Error('lifecycle exploded'));

      control.bindOnStarted(startContext('run-1', surface.bindToken, fakeLifecycle(rejected)));
      await rejected.catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));

      await expect(control.toolRegistrations[0]!.handler({
        executionId: 'e', principal: { id: 'p' }, run: { id: 'run-1' },
        input: {}, signal: new AbortController().signal,
      } as never)).rejects.toThrow(/no frontend is bound/);
      surface.close();
    });
  });

  describe('asking whether a run has an attached session', () => {
    it('answers true only while the surface is attached and bound to that run', async () => {
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: ({ request }) => request.contextRef }, { policy: ALLOW_ALL });
      const base = await listen(control);
      expect(control.hasAttachedSession({ runId: 'run-1' })).toBe(false);

      const surface = await attachSurface(base, 'page.click');
      // Attached but unbound: the run still has no session serving it.
      expect(control.hasAttachedSession({ runId: 'run-1' })).toBe(false);

      control.bindOnStarted(startContext('run-1', surface.bindToken));
      expect(control.hasAttachedSession({ runId: 'run-1' })).toBe(true);
      expect(control.hasAttachedSession({ runId: 'run-2' })).toBe(false);

      surface.close();
      await vi.waitFor(() => expect(control.hasAttachedSession({ runId: 'run-1' })).toBe(false));
    });

    it('offers and authorizes only tools from the live bound session', async () => {
      const control = createFrontendControl({
        capabilities: [PAGE_CLICK, PAGE_FILL], resolveBindToken: ({ request }) => request.contextRef,
      }, { policy: ALLOW_ALL });
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');
      const run = { id: 'run-1' };
      const available = (toolId: string) => control.advertisesTool({ runId: run.id, toolId });
      const authorize = (toolId: string) => {
        const registration = control.toolRegistrations.find(({ descriptor }) => descriptor.id === toolId)!;
        return registration.policy.authorize({ run, tool: registration.descriptor, principal: { id: 'owner' }, input: {} });
      };
      expect(available('page.click')).toBe(false);
      control.bindOnStarted(startContext(run.id, surface.bindToken));
      expect(available('page.click')).toBe(true);
      expect(available('page.fill')).toBe(false);
      expect(available('page.batch')).toBe(true);
      expect(authorize('page.click')).toBe('allow');
      expect(authorize('page.fill')).toBe('deny');
      surface.close();
      await vi.waitFor(() => expect(authorize('page.click')).toBe('deny'));
      expect(available('page.batch')).toBe(false);
    });

    it.each([
      ['no host policy', {}, 'allow'],
      ['a host that switches page actions off', { policy: denyAllFrontendCapabilityPolicy }, 'deny'],
    ] as const)('with %s, a bound tab\'s own action gets the expected decision', async (_name, options, decision) => {
      const control = createFrontendControl({
        capabilities: [PAGE_CLICK], resolveBindToken: ({ request }) => request.contextRef,
      }, options);
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');
      control.bindOnStarted(startContext('run-1', surface.bindToken));
      const registration = control.toolRegistrations[0]!;

      expect(await registration.policy.authorize({ run: { id: 'run-1' }, tool: registration.descriptor, principal: { id: 'owner' }, input: {} })).toBe(decision);
      surface.close();
    });

    it('says why a page action was refused instead of a bare policy denial', async () => {
      const control = createFrontendControl({
        capabilities: [PAGE_CLICK, PAGE_FILL], resolveBindToken: ({ request }) => request.contextRef,
      }, { policy: ALLOW_ALL });
      const registry = createToolRegistry({});
      for (const registration of control.toolRegistrations) registry.register(registration);
      const executor = createToolExecutor({ registry });
      const call = (toolId: string) => executor.execute({ principal: { id: 'owner' }, run: { id: 'run-1' }, toolId, input: {} });

      await expect(call('page.click')).resolves.toMatchObject({ status: 'denied', errorCode: 'TOOL_OPERATION_DENIED', error: expect.stringContaining('No browser tab is attached') });
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');
      control.bindOnStarted(startContext('run-1', surface.bindToken));
      await expect(call('page.fill')).resolves.toMatchObject({ status: 'denied', error: expect.stringContaining('does not offer this page action') });
      surface.close();
    });

    it('answers false once an owned session expires', async () => {
      const timers: Array<() => void> = [];
      const owner = { workspaceId: 'workspace', principalId: 'human', tabId: 'tab' };
      const control = createControl({
        capabilities: [PAGE_CLICK],
        resolveBindToken: ({ request }) => request.contextRef,
        resolveBindOwner: () => owner,
        session: { resolveOwner: async () => owner },
        setTimer: ({ callback }) => { timers.push(callback); return { cancel: () => undefined }; },
      });
      const base = await listen(control);
      const surface = await attachSurface(base, 'page.click');
      control.bindOnStarted(startContext('run-1', surface.bindToken));
      expect(control.hasAttachedSession({ runId: 'run-1' })).toBe(true);

      // The expiry the stream armed is the same detach a client disconnect performs.
      for (const timer of timers.splice(0)) timer();
      expect(control.hasAttachedSession({ runId: 'run-1' })).toBe(false);
      surface.close();
    });
  });

  describe('host reporter (log safety, row 5d)', () => {
    it('hands a stream failure to the host reporter with the request ID the 500 answer carries, and keeps the error out of the body', async () => {
      const failure = new Error('boom api_key=SECRETSECRETSECRETSECRET');
      const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => undefined, session: { resolveOwner: async () => { throw failure; } } });
      const host = fakeDaemonRouteHost();
      const { server, fetch } = createInMemoryServer();
      for (const route of control.routes({ host })) server.route(route);

      const response = await fetch(new Request('http://local/api/frontend-sessions/stream'));

      expect(response.status).toBe(500);
      expect(host.reports).toHaveLength(1);
      expect(host.reports[0]).toMatchObject({ logSource: 'frontend-sessions:stream', report: { source: 'stream', error: failure } });
      expect(await response.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'The page connection could not be opened. Reload the page; if it keeps failing, copy the request ID and report this problem.', requestId: host.reports[0]?.requestId } });
    });
  });
});

it('refuses per-run delivery without the owner gate and rejects an already-aborted binding first', () => {
  const control = createFrontendControl({ capabilities: [PAGE_CLICK], resolveBindToken: () => undefined });
  const owner = { workspaceId: 'ws', principalId: 'reader', tabId: 'tab-1' };
  const request = { runId: 'run-1', bindToken: 'fixture', owner };
  const deliverInvocation = vi.fn();
  const controller = new AbortController();
  expect(() => control.bindRequest({ ...request, signal: controller.signal }, { deliverInvocation }))
    .toThrow('Run-specific frontend delivery needs an owner hook');
  controller.abort();
  expect(() => control.bindRequest({ ...request, signal: controller.signal }, { deliverInvocation }))
    .toThrow('Frontend request cancelled');
  expect(deliverInvocation).not.toHaveBeenCalled();
});
