import { expect, it, vi } from 'vitest';
import { createFrontendSessionRegistry } from '../../../frontend-session-registry.js';
import { INTERNAL_FAILURE_MARKER, SCOPED_FRONTEND_PREFIX, startRouteHarness, throwingDeps } from './harness.js';
import { openStream } from './stream-reader.js';

it('throwing dependencies preserve named values but reject undeclared nested operations without becoming thenables', async () => {
  const deps: Record<PropertyKey, unknown> = throwingDeps({ configured: 'kept' });
  expect(deps.configured).toBe('kept');
  expect('missing' in deps).toBe(true);
  expect(deps.then).toBeUndefined();
  expect(deps[Symbol.iterator]).toBeUndefined();
  expect(await Promise.resolve(deps)).toBe(deps);
  const nested = deps.missing as Record<PropertyKey, unknown>;
  expect(nested.then).toBeUndefined();
  expect(nested[Symbol.iterator]).toBeUndefined();
  expect(() => (nested.operation as () => unknown)()).toThrow(new Error(INTERNAL_FAILURE_MARKER));
});

it('the scoped harness attaches an owned session and releases it when the client disconnects', async () => {
  const registry = createFrontendSessionRegistry({});
  const owner = { workspaceId: 'w', principalId: 'p', tabId: 't' };
  const detach = vi.fn();
  const attach = registry.attach.bind(registry);
  const harness = await startRouteHarness({}, { familyDeps: { 'frontend-sessions (scoped)': {
    resolveOwner: async () => owner, newSessionId: () => 'owned-session',
    resolveCapacityKeys: undefined, allowedCapabilities: undefined, sessionTtlMs: undefined,
    registry: { ...registry, attach: (required: Parameters<typeof attach>[0]) => {
      const handle = attach(required);
      return { ...handle, detach: (required: Record<string, never>) => { detach(required); handle.detach(required); } };
    } },
  } } });
  try {
    const stream = await openStream({ harness, route: `GET ${SCOPED_FRONTEND_PREFIX}/stream` }, { query: '?capability=page.read' });
    try {
      expect(stream.response.status).toBe(200);
      const frames = await stream.next();
      expect(frames).toHaveLength(1);
      const attached = JSON.parse(frames[0]!.slice('data: '.length)) as { type: string; sessionId: string; bindToken: string };
      expect(attached).toEqual({ type: 'attached', sessionId: 'owned-session', bindToken: expect.any(String) });
      expect(registry.ownsSession({ sessionId: 'owned-session', bindToken: attached.bindToken, owner })).toBe(true);
      stream.abort();
      await vi.waitFor(() => expect(detach).toHaveBeenCalledExactlyOnceWith({}));
      expect(registry.ownsSession({ sessionId: 'owned-session', bindToken: attached.bindToken, owner })).toBe(false);
    } finally { stream.abort(); }
  } finally { await harness.close(); }
});
