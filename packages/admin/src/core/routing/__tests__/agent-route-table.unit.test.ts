import { describe, expect, it, vi } from 'vitest';
import { createRouteNavigationTools } from '@jini-ai/agentic/core';
import type { AdminPanel } from '../../manifest/types.js';
import { createAdminAgentRouteTable, type AdminAgentRouteEffects } from '../agent-route-table.js';

const panels: readonly AdminPanel[] = [
  { id: 'dashboard', description: 'Home', agentNavigation: 'public', render: null },
  {
    id: 'pages', description: 'Pages', render: null, permissions: ['content.write'], anyOfPermissions: ['content.own', 'content.all'],
    agentAliases: ['/old-pages'], routes: [{ pattern: '/:id/edit', view: 'edit' }], allowedQueryParams: { tab: ['history'] },
  },
  { id: 'settings', description: 'Settings', render: null },
];

const cleanHost = {
  readMountedPanels: () => [],
  authorize: () => true,
  navigate: () => {},
} satisfies AdminAgentRouteEffects;

describe('createAdminAgentRouteTable', () => {
  it('resolves concrete detail and index paths from the shell manifest', () => {
    const table = createAdminAgentRouteTable({ panels, effects: cleanHost });
    expect(table.resolve({ path: '/pages/42/edit' })).toEqual({
      id: 'pages:edit', path: '/pages/42/edit', access: { allOf: ['content.write'], anyOf: ['content.own', 'content.all'] },
      allowedQueryParams: { tab: ['history'] },
    });
    expect(table.resolve({ path: '/pages/42/unknown' })).toBeUndefined();
    expect(table.resolve({ path: '/' })).toEqual({ id: 'dashboard', path: '/', access: 'public' });
    expect(table.resolve({ path: '/settings' })).toEqual({ id: 'settings', path: '/settings' });
    expect(createAdminAgentRouteTable({ panels, effects: cleanHost, defaultPanelId: 'settings' }).resolve({ path: '/' }))
      .toEqual({ id: 'settings', path: '/' });
  });

  it('does not let the explicit public marker bypass real permissions', async () => {
    const authorize = vi.fn<AdminAgentRouteEffects['authorize']>(() => false);
    const marked = [{ ...panels[1]!, agentNavigation: 'public' as const }];
    const table = createAdminAgentRouteTable({ panels: marked, effects: { ...cleanHost, authorize } });
    const tool = createRouteNavigationTools({ ports: table });
    await expect(tool.execute({ capabilityId: 'navigation.route', input: { route: '/pages' } })).resolves.toEqual({
      ok: false, error: { code: 'route_not_available', reason: 'That route is not available.' },
    });
    expect(authorize).toHaveBeenCalledExactlyOnceWith({ permission: 'content.write' }, {});
  });

  it.each([
    { grants: ['content.own'], permitted: false },
    { grants: ['content.write'], permitted: false },
    { grants: ['content.write', 'content.all'], permitted: true },
  ])('requires both all-of and any-of grants for $grants', async ({ grants, permitted }) => {
    const authorize = vi.fn<AdminAgentRouteEffects['authorize']>(({ permission }) => grants.includes(permission));
    const table = createAdminAgentRouteTable({ panels, effects: { ...cleanHost, authorize } });
    const entry = table.resolve({ path: '/pages' })!;
    await expect(table.authorize({ entry })).resolves.toBe(permitted);
  });

  it('resolves only declared aliases and preserves real route precedence', () => {
    const dashboard = { ...panels[0]!, agentAliases: ['/pages', '/pages/42/edit', '/'] };
    const table = createAdminAgentRouteTable({ panels: [dashboard, ...panels.slice(1)], effects: cleanHost });
    expect(table.resolve({ path: '/old-pages/' })).toMatchObject({ id: 'pages', path: '/pages' });
    expect(table.canonicalize({ routeId: '/old-pages?tab=history' })).toBe('pages');
    expect(table.canonicalize({ routeId: '/old-settings' })).toBeUndefined();
    expect(table.resolve({ path: '/pages' })?.id).toBe('pages');
    expect(table.resolve({ path: '/pages//42/edit/' })?.id).toBe('pages:edit');
    expect(createAdminAgentRouteTable({ panels: [dashboard, ...panels.slice(1)], effects: cleanHost, defaultPanelId: 'settings' })
      .canonicalize({ routeId: '///' })).toBe('settings');
    expect(createAdminAgentRouteTable({ panels: [dashboard], effects: cleanHost, defaultPanelId: 'settings' })
      .resolve({ path: '/' })).toBeUndefined();
  });

  it('forwards declared query, awaits the host router, and recognizes an observed alias', async () => {
    let landed: string | undefined;
    const navigate = vi.fn<AdminAgentRouteEffects['navigate']>(async () => {
      await Promise.resolve();
      landed = '/old-pages';
    });
    const readLanding = vi.fn<NonNullable<AdminAgentRouteEffects['readLanding']>>(() => ({
      ok: true, confirmation: 'confirmed', landedRouteId: landed!,
    }));
    const table = createAdminAgentRouteTable({ panels, effects: { ...cleanHost, navigate, readLanding } });
    const tool = createRouteNavigationTools({ ports: table });
    await expect(tool.execute({ capabilityId: 'navigation.route', input: { route: '/pages?tab=history' } })).resolves.toEqual({
      ok: true, routeId: 'pages', confirmation: 'confirmed',
    });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: '/pages?tab=history' }, {});
    expect(readLanding).toHaveBeenCalledExactlyOnceWith({ routeId: 'pages' }, {});
    await expect(tool.execute({ capabilityId: 'navigation.route', input: { route: '/pages?tab=unlisted' } })).resolves.toEqual({
      ok: false, error: { code: 'route_not_available', reason: 'That route is not available.' },
    });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('counts dirty mounted panels beyond the destination by default', async () => {
    const navigate = vi.fn<AdminAgentRouteEffects['navigate']>();
    const previouslyMounted = { isDirty: true };
    const readMountedPanels = () => [{ isDirty: false }, previouslyMounted];
    const table = createAdminAgentRouteTable({ panels, effects: { ...cleanHost, navigate, readMountedPanels } });
    const tool = createRouteNavigationTools({ ports: table });
    const required = { capabilityId: 'navigation.route', input: { route: '/pages' } };
    await expect(tool.execute(required)).resolves.toMatchObject({ ok: false, error: { code: 'unsaved_changes' } });
    expect(navigate).not.toHaveBeenCalled();
    previouslyMounted.isDirty = false;
    await expect(tool.execute(required)).resolves.toEqual({ ok: true, routeId: 'pages', confirmation: 'unsupported' });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: '/pages' }, {});
  });

  it('lets the host bind its own live aggregate', () => {
    const hasUnsavedChanges = vi.fn<NonNullable<AdminAgentRouteEffects['hasUnsavedChanges']>>().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const table = createAdminAgentRouteTable({ panels, effects: { authorize: () => true, navigate: () => {}, hasUnsavedChanges } });
    expect(table.hasUnsavedChanges({})).toBe(true);
    expect(table.hasUnsavedChanges({})).toBe(false);
    expect(hasUnsavedChanges.mock.calls).toEqual([[{}], [{}]]);
  });

  it('refuses a pinned route that disappeared while its permission was being checked', async () => {
    const current = [...panels];
    const navigate = vi.fn<AdminAgentRouteEffects['navigate']>();
    const logRefusal = vi.fn<NonNullable<AdminAgentRouteEffects['logRefusal']>>();
    const authorize = () => {
      current.splice(1, 1);
      return true;
    };
    const table = createAdminAgentRouteTable({ panels: current, effects: { ...cleanHost, authorize, navigate, logRefusal } });
    await expect(createRouteNavigationTools({ ports: table }).execute({ capabilityId: 'navigation.route', input: { route: '/pages' } }))
      .resolves.toEqual({ ok: false, error: { code: 'route_not_available', reason: 'That route is not available.' } });
    expect(navigate).not.toHaveBeenCalled();
    expect(logRefusal).toHaveBeenCalledExactlyOnceWith({ routeId: 'pages', reason: 'not-found' });
  });
});
