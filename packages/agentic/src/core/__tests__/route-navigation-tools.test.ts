import { describe, expect, it, vi } from 'vitest';
import type { AgentRouteEntry, AgentRouteTablePort } from '@jini-ai/core/contracts/site/agentic';
import { createRouteNavigationTools, DEFAULT_RUN_NAVIGATION_LIMIT, ROUTE_NAVIGATION_CAPABILITY } from '../route-navigation-tools.js';

const entries: readonly AgentRouteEntry[] = [
  { id: 'home', path: '/', access: 'public' },
  {
    id: 'pages:edit', path: '/pages/42/edit', access: { allOf: ['content.write'] },
    allowedQueryParams: { tab: ['details', 'history'], find: null },
  },
  { id: 'settings', path: '/settings' },
];

const UNAVAILABLE = { ok: false, error: { code: 'route_not_available', reason: 'That route is not available.' } } as const;
const CAP_REACHED = {
  ok: false, error: { code: 'navigation_limit_reached', reason: 'This run has reached its navigation limit. Continue without opening another route.' },
} as const;

function fixture(overrides: Partial<AgentRouteTablePort> = {}) {
  const open = vi.fn<AgentRouteTablePort['open']>(({ routeId }) => ({ ok: true, landedRouteId: routeId, confirmation: 'confirmed' }));
  const authorize = vi.fn<AgentRouteTablePort['authorize']>(() => true);
  const logRefusal = vi.fn<NonNullable<AgentRouteTablePort['logRefusal']>>();
  const ports: AgentRouteTablePort = {
    resolve: ({ path }) => entries.find(entry => entry.path === path),
    canonicalize: ({ routeId }) => routeId === '/old-editor' ? 'pages:edit' : undefined,
    hasUnsavedChanges: () => false,
    authorize,
    open,
    logRefusal,
    ...overrides,
  };
  return { ports, open, authorize, logRefusal };
}

function request(
  required: { route: string },
  { tool = createRouteNavigationTools({ ports: fixture().ports }), signal }: {
    tool?: ReturnType<typeof createRouteNavigationTools>; signal?: AbortSignal;
  } = {},
) {
  return tool.execute(
    { capabilityId: ROUTE_NAVIGATION_CAPABILITY.id, input: required },
    signal === undefined ? {} : { signal },
  );
}

describe('navigation.route', () => {
  it('opens a concrete detail route only after checking its permission', async () => {
    const { ports, open, authorize } = fixture();
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/pages/42/edit' }, { tool })).resolves.toEqual({ ok: true, routeId: 'pages:edit', confirmation: 'confirmed' });
    expect(authorize).toHaveBeenCalledExactlyOnceWith({ entry: entries[1] }, {});
    expect(open).toHaveBeenCalledExactlyOnceWith({ routeId: 'pages:edit', path: '/pages/42/edit' }, {});
  });

  it('uses the public sentinel and denies an undeclared permission', async () => {
    const { ports, authorize, open } = fixture();
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/' }, { tool })).resolves.toEqual({ ok: true, routeId: 'home', confirmation: 'confirmed' });
    await expect(request({ route: '/settings' }, { tool })).resolves.toEqual(UNAVAILABLE);
    expect(authorize).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('uses one refusal for absent or forbidden routes, with different host log reasons', async () => {
    const { ports, logRefusal, open } = fixture({ authorize: () => false });
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/absent' }, { tool })).resolves.toEqual(UNAVAILABLE);
    await expect(request({ route: '/pages/42/edit' }, { tool })).resolves.toEqual(UNAVAILABLE);
    expect(open).not.toHaveBeenCalled();
    expect(logRefusal.mock.calls.map(([entry]) => entry.reason)).toEqual(['unknown-route', 'not-permitted']);
  });

  it.each(['forbidden', 'not-found', 'redirected'] as const)('redacts the runtime %s refusal', async code => {
    const { ports, logRefusal } = fixture({ open: () => ({ ok: false, code }) });
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/' }, { tool })).resolves.toEqual(UNAVAILABLE);
    expect(logRefusal).toHaveBeenCalledExactlyOnceWith({ routeId: 'home', reason: code });
  });

  it('refuses to open while dirty and tells the agent to ask the user', async () => {
    const { ports, open, logRefusal } = fixture({ hasUnsavedChanges: () => true });
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/' }, { tool })).resolves.toEqual({
      ok: false, error: { code: 'unsaved_changes', reason: 'There are unsaved changes. Ask the user to save or discard them before navigating.' },
    });
    expect(logRefusal).toHaveBeenCalledExactlyOnceWith({ routeId: 'home', reason: 'unsaved-changes' });
    expect(open).not.toHaveBeenCalled();
  });

  it('accepts unsupported confirmation, but refuses an unconfirmed landing', async () => {
    const { ports } = fixture({ open: vi.fn<AgentRouteTablePort['open']>()
      .mockResolvedValueOnce({ ok: true, confirmation: 'unsupported' })
      .mockResolvedValueOnce({ ok: true, confirmation: 'unconfirmed' }) });
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/' }, { tool })).resolves.toEqual({ ok: true, routeId: 'home', confirmation: 'unsupported' });
    await expect(request({ route: '/' }, { tool })).resolves.toEqual({
      ok: false, error: { code: 'landing_unconfirmed', reason: 'The route was requested but the landing was not confirmed. Do not assume it opened.' },
    });
  });

  it.each([
    { landedRouteId: '/old-editor', expected: { ok: true, routeId: 'pages:edit', confirmation: 'confirmed' } },
    { landedRouteId: '/undeclared-editor', expected: {
      ok: false, error: { code: 'landing_unconfirmed', reason: 'The route was requested but the landing was not confirmed. Do not assume it opened.' },
    } },
  ])('compares a confirmed $landedRouteId landing by canonical id', async ({ landedRouteId, expected }) => {
    const { ports } = fixture({ open: () => ({ ok: true, confirmation: 'confirmed', landedRouteId }) });
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/pages/42/edit' }, { tool })).resolves.toEqual(expected);
  });

  it('forwards only the concrete path and valid declared query, preserving encoded values', async () => {
    const { ports, open } = fixture();
    const tool = createRouteNavigationTools({ ports });
    const route = '/pages/42/edit?tab=details&find=a%26b';
    await expect(request({ route }, { tool })).resolves.toEqual({ ok: true, routeId: 'pages:edit', confirmation: 'confirmed' });
    expect(open).toHaveBeenCalledExactlyOnceWith({ routeId: 'pages:edit', path: route }, {});
  });

  it.each([
    '/?tab=details', '/pages/42/edit?mode=history', '/pages/42/edit?tab=details&tab=secret', '/pages/42/edit?constructor=x',
  ])('redacts undeclared query state for %s', async route => {
    const { ports, open, logRefusal } = fixture();
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route }, { tool })).resolves.toEqual(UNAVAILABLE);
    expect(open).not.toHaveBeenCalled();
    expect(logRefusal).toHaveBeenCalledWith(expect.objectContaining({ reason: 'invalid-query' }));
  });

  it.each(['https://example.test/pages', '//example.test/pages', '/pages/#edit', '/pages/ /edit', '/pages/../', '/%2e', '/pages/%2f/edit', '/pages/%ZZ/edit'])(
    'refuses ambiguous or external route %s before consulting the table',
    async route => {
      const resolve = vi.fn<AgentRouteTablePort['resolve']>();
      const tool = createRouteNavigationTools({ ports: fixture({ resolve }).ports });
      await expect(request({ route }, { tool })).resolves.toEqual(UNAVAILABLE);
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it('does not limit navigations by default', async () => {
    const { ports, open } = fixture();
    const tool = createRouteNavigationTools({ ports });
    expect(DEFAULT_RUN_NAVIGATION_LIMIT).toBe(Number.POSITIVE_INFINITY);
    for (let index = 0; index < 100; index += 1) {
      await expect(request({ route: '/' }, { tool })).resolves.toEqual({ ok: true, routeId: 'home', confirmation: 'confirmed' });
    }
    expect(open).toHaveBeenCalledTimes(100);
  });

  it('applies a host limit and scopes the allowance to the bound run', async () => {
    const { ports, open, logRefusal } = fixture();
    const tool = createRouteNavigationTools({ ports }, { maxNavigations: 20 });
    for (let index = 0; index < 20; index += 1) {
      await expect(request({ route: '/' }, { tool })).resolves.toEqual({ ok: true, routeId: 'home', confirmation: 'confirmed' });
    }
    await expect(request({ route: '/' }, { tool })).resolves.toEqual(CAP_REACHED);
    expect(open).toHaveBeenCalledTimes(20);
    expect(logRefusal).toHaveBeenCalledExactlyOnceWith({ routeId: '/', reason: 'navigation-limit' });
    await expect(request({ route: '/' }, { tool: createRouteNavigationTools({ ports }, { maxNavigations: 20 }) })).resolves.toEqual({
      ok: true, routeId: 'home', confirmation: 'confirmed',
    });
  });

  it('enforces the configured cap even while the first request is awaiting authorization', async () => {
    const { ports, open } = fixture({ authorize: () => new Promise<boolean>(resolve => queueMicrotask(() => resolve(true))) });
    const tool = createRouteNavigationTools({ ports }, { maxNavigations: 1 });
    const first = request({ route: '/pages/42/edit' }, { tool });
    const second = request({ route: '/' }, { tool });
    await expect(second).resolves.toEqual(CAP_REACHED);
    await expect(first).resolves.toEqual({ ok: true, routeId: 'pages:edit', confirmation: 'confirmed' });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each([-1, 0.5])('rejects an invalid host limit %s', maxNavigations => {
    expect(() => createRouteNavigationTools({ ports: fixture().ports }, { maxNavigations })).toThrow(RangeError);
  });

  it('checks the capability and schema before consuming the run allowance', async () => {
    const { ports, open } = fixture();
    const tool = createRouteNavigationTools({ ports }, { maxNavigations: 1 });
    await expect(tool.execute({ capabilityId: 'navigation.open', input: { route: '/' } })).rejects.toThrow('not a route navigation capability');
    await expect(tool.execute({ capabilityId: 'navigation.route', input: [] as unknown as Record<string, unknown> })).rejects.toThrow('Pass an object');
    await expect(tool.execute({ capabilityId: 'navigation.route', input: {} })).rejects.toThrow('"route" is required');
    await expect(request({ route: '/' }, { tool })).resolves.toEqual({ ok: true, routeId: 'home', confirmation: 'confirmed' });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('checks abort before requesting a navigation even if authorization returned late', async () => {
    const controller = new AbortController();
    const { ports, open } = fixture({ authorize: () => {
      controller.abort();
      return true;
    } });
    const tool = createRouteNavigationTools({ ports });
    await expect(request({ route: '/pages/42/edit' }, { tool, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(open).not.toHaveBeenCalled();
  });
});
