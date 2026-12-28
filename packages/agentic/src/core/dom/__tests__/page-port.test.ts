import { describe, expect, it, vi } from 'vitest';
import { PAGE_CAPABILITIES } from '../../page-capabilities.js';
import type { PageDriver } from '../../page-driver.js';
import { createNavigationTools } from '../../navigation-tools.js';
import { createRouteNavigationTools, ROUTE_NAVIGATION_CAPABILITY } from '../../route-navigation-tools.js';
import { createDriverPagePort } from '../page-port.js';

// These fixtures use the original required driver methods, with no optional host verbs.
const legacyCapabilities = PAGE_CAPABILITIES.filter(({ id }) =>
  !['page.scroll', 'page.press_key', 'page.go_back', 'page.wait_for', 'page.upload_file',
    'page.hover', 'page.drag', 'page.set_checked', 'page.clear', 'page.read_text', 'page.screenshot', 'page.query'].includes(id));

describe('createDriverPagePort', () => {
  it('advertises only the required page verbs on a legacy driver, in order', () => {
    const port = createDriverPagePort({ driver: {} as PageDriver });
    expect(port.capabilityIds).toEqual(legacyCapabilities.map((capability) => capability.id));
    expect(port.capabilityIds).toContain('page.highlight');
  });

  it('runs a capability through the shared executor against the bound driver', async () => {
    const highlight = vi.fn(async () => {});
    const port = createDriverPagePort({ driver: { highlight } as unknown as PageDriver });
    await port.execute({ capabilityId: 'page.highlight', input: { handle: 'el-1' } });
    expect(highlight).toHaveBeenCalledTimes(1);
    expect(highlight).toHaveBeenCalledWith(expect.objectContaining({ handle: 'el-1' }));
  });

  it('refuses an unknown capability before touching the driver', async () => {
    const highlight = vi.fn(async () => {});
    const port = createDriverPagePort({ driver: { highlight } as unknown as PageDriver });
    await expect(port.execute({ capabilityId: 'page.teleport', input: {} })).rejects.toThrow('unknown page capability: page.teleport');
    expect(highlight).not.toHaveBeenCalled();
  });

  it('claims and executes only the explicitly installed navigation verbs alongside existing page verbs', async () => {
    const openPage = vi.fn(() => ({ ok: true } as const));
    const navigation = createNavigationTools({ ports: {
      listPages: () => [{ id: 'notes', label: 'Notes', section: 'Work', description: 'Browse notes' }], openPage,
      readContext: () => ({ route: '/notes', tab: null, openRecord: null, selection: null, visibleItems: [] }),
    } });
    const port = createDriverPagePort({ driver: {} as PageDriver }, { navigation });
    expect(port.capabilityIds).toEqual([...legacyCapabilities.map(({ id }) => id), ...navigation.capabilityIds]);
    await expect(port.execute({ capabilityId: 'navigation.open', input: { page: 'notes', item: 'n1' } }))
      .resolves.toEqual({ ok: true, page: 'notes', item: 'n1', selection: 'unsupported' });
    expect(openPage).toHaveBeenCalledTimes(1);
    await expect(port.execute({ capabilityId: 'page.context', input: {} })).resolves.toMatchObject({ route: '/notes' });
  });

  it('serves host routes alongside the legacy navigation commands when bound for the run', async () => {
    const open = vi.fn(() => ({ ok: true, confirmation: 'unsupported' } as const));
    const routeNavigation = createRouteNavigationTools({ ports: {
      resolve: () => ({ id: 'notes', path: '/notes', access: 'public' }),
      canonicalize: () => undefined,
      hasUnsavedChanges: () => false,
      authorize: () => false,
      open,
    } });
    const pages = [{ id: 'notes', label: 'Notes', section: 'Work', description: 'Browse notes' }];
    const navigation = createNavigationTools({ ports: {
      listPages: () => pages, openPage: () => ({ ok: true }),
      readContext: () => ({ route: '/notes', tab: null, openRecord: null, selection: null, visibleItems: [] }),
    } });
    const port = createDriverPagePort({ driver: {} as PageDriver }, { navigation, routeNavigation });
    expect(port.capabilityIds).toEqual([
      ...legacyCapabilities.map(({ id }) => id), ...navigation.capabilityIds, ROUTE_NAVIGATION_CAPABILITY.id,
    ]);
    await expect(port.execute({ capabilityId: 'navigation.list', input: {} })).resolves.toEqual(pages);
    await expect(port.execute({ capabilityId: ROUTE_NAVIGATION_CAPABILITY.id, input: { route: '/notes' } }))
      .resolves.toEqual({ ok: true, routeId: 'notes', confirmation: 'unsupported' });
    expect(open).toHaveBeenCalledExactlyOnceWith({ routeId: 'notes', path: '/notes' }, {});
  });
});
