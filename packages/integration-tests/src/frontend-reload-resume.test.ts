/**
 * @file Attach, reload, resume, page tool call: the real daemon routes and registry, the real chat
 * bridge and the real admin tab stream, joined by an in-memory server. Only the browser is faked.
 */
import { createInMemoryServer, createTestRouteHost, fakeTimingSafeEqual } from '@jini-ai/core/contracts/server/testing';
import { createFrontendSessionRegistry } from '@jini-ai/daemon';
import { frontendSessionRoutes } from '@jini-ai/daemon/http';
import { createFrontendSessionBridge, type FrontendSessionBridgeArgs } from '@jini-ai/chat/browser/frontend-session-bridge';
import { openTabEventSource } from '@jini-ai/admin/shell/lib/tab-event-source';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); });

function daemon() {
  const registry = createFrontendSessionRegistry({});
  const { server, fetch: serve } = createInMemoryServer();
  const host = {
    context: createTestRouteHost(),
    reportInternalError: () => ({ code: 'INTERNAL_ERROR', message: 'failed', requestId: 'req-1' }),
    scheduler: { every: () => 0, cancel: () => {} },
    timingSafeEqual: fakeTimingSafeEqual(),
    jsonBodyMaxBytes: 1024 * 1024,
  } as unknown as Parameters<typeof frontendSessionRoutes>[0]['host'];
  const owner = (request: { headers: { get(name: string): string | null } }) => ({ workspaceId: 'w', principalId: 'p', tabId: request.headers.get('x-tab') ?? '' });
  for (const route of frontendSessionRoutes({ host, deps: {
    registry, resolveOwner: async ({ request }) => owner(request),
    setTimer: () => ({ cancel: () => {} }),
  } })) server.route(route);
  const urls: string[] = [];
  const send: typeof globalThis.fetch = (input, init) => {
    urls.push(String(input));
    return serve(new Request(new URL(String(input), 'http://local'), init));
  };
  return { registry, send, urls, owner: { workspaceId: 'w', principalId: 'p', tabId: 'tab-1' } };
}

/** What a browser does with `EventSource`: same request, no custom headers. */
function headerlessEventSource(send: typeof globalThis.fetch) {
  return class extends EventTarget {
    readonly readyState = 0;
    private readonly abort = new AbortController();
    constructor(url: string) {
      super();
      void send(url, { headers: { 'x-tab': 'tab-1' }, signal: this.abort.signal }).then(async (response) => {
        const reader = response.body!.getReader();
        for (;;) {
          const next = await reader.read();
          if (next.done) return;
          for (const line of new TextDecoder().decode(next.value).split('\n')) {
            if (line.startsWith('data: ')) this.dispatchEvent(new MessageEvent('message', { data: line.slice(6) }));
          }
        }
      }).catch(() => {});
    }
    close(): void { this.abort.abort(); }
  };
}

/** One document's life: its own page events and its own bridge over the shared per-tab proof store. */
function loadPage({ send, saved, reload }: { send: typeof globalThis.fetch; saved: Map<string, string>; reload: boolean }) {
  const pageHide = new Set<() => void>();
  const visibilityListeners = new Set<() => void>();
  const clock = { now: 0, due: undefined as (() => void) | undefined };
  const visibility = {
    visibilityState: 'visible' as 'visible' | 'hidden',
    addEventListener: (_kind: string, listener: () => void) => { visibilityListeners.add(listener); },
    removeEventListener: (_kind: string, listener: () => void) => { visibilityListeners.delete(listener); },
  };
  const show = (state: 'visible' | 'hidden') => { visibility.visibilityState = state; for (const listener of [...visibilityListeners]) listener(); };
  const ports = {
    visibility,
    page: {
      addEventListener: (kind: string, listener: () => void) => { if (kind === 'pagehide') pageHide.add(listener); },
      removeEventListener: (_kind: string, listener: () => void) => { pageHide.delete(listener); },
    },
    now: () => clock.now,
    schedule: ({ work }: { work: () => void }) => { clock.due = work; return () => {}; },
    orFallbackSync: () => undefined,
  };
  const reloadProof: NonNullable<FrontendSessionBridgeArgs['reloadProof']> = {
    take: ({ key }) => { const token = reload ? saved.get(key) : undefined; saved.delete(key); return token; },
    save: ({ key, token }) => { saved.set(key, token); },
    onLeave: ({ listener }) => { pageHide.add(listener); return () => pageHide.delete(listener); },
  };
  const bridge = createFrontendSessionBridge(
    { baseUrl: '', fetch: send, headers: () => ({ 'x-tab': 'tab-1' }), reloadProof,
      openStream: (args) => openTabEventSource(args, { ports, fetch: send }) },
    { page: { capabilityIds: ['page.read'], execute: async () => ({ title: reload ? 'reloaded' : 'first' }) } },
  );
  /** Hidden long enough for the shared stream to drop its idle connection. */
  const idle = () => { show('hidden'); clock.now += 31_000; clock.due?.(); };
  return { bridge, leave: () => { for (const listener of [...pageHide]) listener(); }, idle, wake: () => show('visible') };
}

it('answers a page tool call for the same run after the page reloads', async () => {
  const { registry, send, urls, owner } = daemon();
  vi.stubGlobal('EventSource', headerlessEventSource(send));
  const saved = new Map<string, string>();

  const first = loadPage({ send, saved, reload: false });
  const attached = await first.bridge.ready;
  registry.bindRunByToken({ runId: 'run-1', bindToken: attached.bindToken, owner });
  await expect(registry.invoke({ runId: 'run-1', capabilityId: 'page.read', input: {} })).resolves.toEqual({ title: 'first' });

  // Unload: the pagehide listeners save the proof and close the stream.
  first.leave();
  await vi.waitFor(() => expect(registry.sessionFor({ runId: 'run-1' })).toBeUndefined());

  const second = loadPage({ send, saved, reload: true });
  const resumed = await second.bridge.ready;
  await expect(registry.invoke({ runId: 'run-1', capabilityId: 'page.read', input: {} })).resolves.toEqual({ title: 'reloaded' });
  for (const url of urls) {
    expect(url).not.toContain(attached.bindToken);
    expect(url).not.toContain(resumed.bindToken);
  }
  second.bridge.close();
  first.bridge.close();
});

it('keeps the same run bound when the tab stream drops while hidden and reopens', async () => {
  const { registry, send, owner } = daemon();
  const page = loadPage({ send, saved: new Map(), reload: false });
  const attached = await page.bridge.ready;
  registry.bindRunByToken({ runId: 'run-2', bindToken: attached.bindToken, owner });

  // Twice: the second reopen only resumes if it sends the proof issued by the first.
  for (let round = 0; round < 2; round += 1) {
    page.idle();
    await vi.waitFor(() => expect(registry.sessionFor({ runId: 'run-2' })).toBeUndefined());
    page.wake();
    await vi.waitFor(() => expect(registry.sessionFor({ runId: 'run-2' })).toBeDefined());
    await vi.waitFor(() => expect(page.bridge.bindToken()).toBeDefined());
    await expect(registry.invoke({ runId: 'run-2', capabilityId: 'page.read', input: {} })).resolves.toEqual({ title: 'first' });
  }
  page.bridge.close();
});
