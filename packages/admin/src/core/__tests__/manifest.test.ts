import { buildAgentScreens } from "../manifest/rules.js";
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  buildAgentPageMap,
  buildNav,
  panelHref,
  resolveAgentPageId,
  resolvePanels,
} from '../manifest/rules.js';
import type { AdminPanel } from '../manifest/types.js';

const p = (id: string, extra: Partial<AdminPanel<null>> = {}): AdminPanel<null> => ({
  id,
  description: `Manage ${id}.`,
  render: null,
  ...extra,
});

describe('resolvePanels', () => {
  it('keeps a panel with no requirements', () => {
    expect(resolvePanels({ panels: [p('users')] }).map((x) => x.id)).toEqual(['users']);
  });

  it('drops a panel whose required capability is not wired', () => {
    const panels = [p('users'), p('payments', { requires: ['payments'] })];
    expect(resolvePanels({ panels: panels }, { capabilities: [] }).map((x) => x.id)).toEqual(['users']);
  });

  it('keeps a panel once its capability is wired', () => {
    const panels = [p('payments', { requires: ['payments'] })];
    expect(resolvePanels({ panels: panels }, { capabilities: ['payments'] }).map((x) => x.id)).toEqual(['payments']);
  });

  it('requires every capability, not just one', () => {
    const panels = [p('deploy', { requires: ['deploy', 'github'] })];
    expect(resolvePanels({ panels: panels }, { capabilities: ['deploy'] })).toHaveLength(0);
    expect(resolvePanels({ panels: panels }, { capabilities: ['deploy', 'github'] })).toHaveLength(1);
  });

  it('drops a panel the operator lacks permission for', () => {
    const panels = [p('users', { permissions: ['users.read'] })];
    expect(resolvePanels({ panels: panels }, { permissions: [] })).toHaveLength(0);
    expect(resolvePanels({ panels: panels }, { permissions: ['users.read'] })).toHaveLength(1);
  });

  it('lets the owner wildcard satisfy any permission', () => {
    const panels = [p('users', { permissions: ['users.read', 'users.write'] })];
    expect(resolvePanels({ panels: panels }, { permissions: ['*'] })).toHaveLength(1);
  });

  it('preserves registration order', () => {
    const panels = [p('c'), p('a'), p('b')];
    expect(resolvePanels({ panels: panels }).map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('buildNav', () => {
  it('omits a panel with no nav entry, without dropping it from routing', () => {
    // `settings-raw` in the reference implementation is exactly this: reachable by URL, deliberately not in the sidebar.
    const panels = [p('dashboard', { nav: { label: 'Overview' } }), p('settings-raw')];
    const nav = buildNav({ panels: panels });
    expect(nav.flatMap((g) => g.items).map((i) => i.id)).toEqual(['dashboard']);
  });

  it('puts the ungrouped row first even when registered last', () => {
    const panels = [
      p('users', { nav: { label: 'Users', group: 'People' } }),
      p('dashboard', { nav: { label: 'Overview' } }),
    ];
    const nav = buildNav({ panels: panels });
    expect(nav[0]?.label).toBeUndefined();
    expect(nav[0]?.items.map((i) => i.id)).toEqual(['dashboard']);
    expect(nav[1]?.label).toBe('People');
  });

  it('orders groups by their first member and collects later members into the existing group', () => {
    const panels = [
      p('posts', { nav: { label: 'Posts', group: 'Content' } }),
      p('users', { nav: { label: 'Users', group: 'People' } }),
      p('pages', { nav: { label: 'Pages', group: 'Content' } }),
    ];
    expect(buildNav({ panels: panels }).map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ['Content', ['posts', 'pages']],
      ['People', ['users']],
    ]);
  });

  it('sorts within a group by order ascending', () => {
    const panels = [
      p('b', { nav: { label: 'B', group: 'G', order: 2 } }),
      p('a', { nav: { label: 'A', group: 'G', order: 1 } }),
    ];
    expect(buildNav({ panels: panels })[0]?.items.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('keeps registration order as a stable tiebreak for equal order values', () => {
    const panels = [
      p('first', { nav: { label: 'First', group: 'G', order: 1 } }),
      p('second', { nav: { label: 'Second', group: 'G', order: 1 } }),
    ];
    expect(buildNav({ panels: panels })[0]?.items.map((i) => i.id)).toEqual(['first', 'second']);
  });

  it('sorts a missing order last rather than treating it as zero', () => {
    const panels = [
      p('unordered', { nav: { label: 'U', group: 'G' } }),
      p('ordered', { nav: { label: 'O', group: 'G', order: 5 } }),
    ];
    expect(buildNav({ panels: panels })[0]?.items.map((i) => i.id)).toEqual(['ordered', 'unordered']);
  });

  it('emits route paths, not URLs', () => {
    const panels = [p('settings', { nav: { label: 'Settings' } })];
    expect(buildNav({ panels: panels })[0]?.items[0]?.href).toBe('/settings');
  });
});

describe('panelHref', () => {
  it('maps the dashboard to the root', () => {
    expect(panelHref({ panelId: 'dashboard' })).toBe('/');
  });

  it('maps any other panel to its own segment', () => {
    expect(panelHref({ panelId: 'settings' })).toBe('/settings');
  });
});

describe('buildAgentPageMap', () => {
  it('excludes a panel that never opted in — the allowlist default', () => {
    expect(buildAgentPageMap({ panels: [p('secrets')] })).toEqual({});
  });

  it('excludes an explicit false', () => {
    expect(buildAgentPageMap({ panels: [p('secrets', { agentReachable: false })] })).toEqual({});
  });

  it('includes only explicit opt-ins', () => {
    const panels = [p('users', { agentReachable: true }), p('secrets')];
    expect(buildAgentPageMap({ panels: panels })).toEqual({ users: '/users' });
  });

  it('maps an agent-reachable dashboard to the root path', () => {
    expect(buildAgentPageMap({ panels: [p('dashboard', { agentReachable: true })] })).toEqual({ dashboard: '/' });
  });

  it('cannot be satisfied by nav presence alone — nav and agent reach are independent', () => {
    const panels = [p('users', { nav: { label: 'Users' } })];
    expect(buildAgentPageMap({ panels: panels })).toEqual({});
  });

  it('publishes a param-free detail route as its own destination', () => {
    // The reference implementation's real case: `widget-regions -> /widgets/regions`.
    const panels = [
      p('widgets', {
        agentReachable: true,
        routes: [
          { pattern: '/regions', view: 'widget-regions', agentPageId: 'widget-regions' },
          { pattern: '/regions/:regionKey', view: 'region-editor', agentPageId: 'widget-regions' },
        ],
      }),
    ];
    expect(buildAgentPageMap({ panels: panels })).toEqual({
      widgets: '/widgets',
      'widget-regions': '/widgets/regions',
    });
  });

  it('skips a param-free route that names no agent page id', () => {
    const panels = [
      p('widgets', { agentReachable: true, routes: [{ pattern: '/regions', view: 'widget-regions' }] }),
    ];
    expect(buildAgentPageMap({ panels: panels })).toEqual({ widgets: '/widgets' });
  });

  it('never publishes a parameterized route — an agent has no id to supply', () => {
    const panels = [
      p('posts', { routes: [{ pattern: '/:postId', view: 'editor', agentPageId: 'post-editor' }] }),
    ];
    expect(buildAgentPageMap({ panels: panels })).toEqual({});
  });

  describe('defaultReachable', () => {
    it('includes a panel that left agentReachable unset, when the host opts into the flipped default', () => {
      const panels = [p('users'), p('dashboard')];
      expect(buildAgentPageMap({ panels: panels }, { defaultReachable: true })).toEqual({ users: '/users', dashboard: '/' });
    });

    it('still excludes a panel with an explicit agentReachable: false, even under the flipped default', () => {
      const panels = [p('secrets', { agentReachable: false })];
      expect(buildAgentPageMap({ panels: panels }, { defaultReachable: true })).toEqual({});
    });

    it('still includes an explicit agentReachable: true, whichever way the default is set', () => {
      const panels = [p('users', { agentReachable: true })];
      expect(buildAgentPageMap({ panels: panels }, { defaultReachable: false })).toEqual({ users: '/users' });
    });

    it('defaults to false when omitted — identical to calling with no options at all', () => {
      const panels = [p('secrets')];
      expect(buildAgentPageMap({ panels: panels }, {})).toEqual({});
    });
  });
});

describe('resolveAgentPageId', () => {
  const panels = [
    p('posts', { routes: [{ pattern: '/:postId', view: 'post-editor' }] }),
    p('widgets', {
      routes: [
        { pattern: '/regions', view: 'widget-regions', agentPageId: 'widget-regions' },
        { pattern: '/regions/:regionKey', view: 'region-editor', agentPageId: 'widget-regions' },
      ],
    }),
  ];

  it('reports no page for a panel id that is not in the resolved set', () => {
    expect(resolveAgentPageId({ panels: panels, panelId: 'removed', view: null })).toBeNull();
  });

  it('reports the panel id for an index view', () => {
    expect(resolveAgentPageId({ panels: panels, panelId: 'posts', view: null })).toBe('posts');
  });

  it('reports the list page for a detail route with no override', () => {
    // `/posts/abc` -> `posts`, the nearest id an agent can act on.
    expect(resolveAgentPageId({ panels: panels, panelId: 'posts', view: 'post-editor' })).toBe('posts');
  });

  it('reports the override for a route that has one', () => {
    // The documented bug: without this, navigating to `widget-regions` reported `widgets`.
    expect(resolveAgentPageId({ panels: panels, panelId: 'widgets', view: 'widget-regions' })).toBe('widget-regions');
  });

  it('reports the override from a parameterized editor route too', () => {
    expect(resolveAgentPageId({ panels: panels, panelId: 'widgets', view: 'region-editor' })).toBe('widget-regions');
  });

  it('returns null for an unmatched route', () => {
    expect(resolveAgentPageId({ panels: panels, panelId: null, view: null })).toBeNull();
  });
});

it('published screens require a typed purpose, tolerate legacy panels and derive templates from their owner', () => {
  expectTypeOf<AdminPanel<null>>().toMatchTypeOf<{ readonly description: string }>();
  // Older/untyped contributions must not crash the bundle; host drift tests reject missing copy.
  const legacyPanel = { id: 'new-panel', render: null } as AdminPanel<null>;
  expect(buildAgentScreens({ panels: [legacyPanel] }, { defaultReachable: true })[0])
    .toMatchObject({ label: 'New Panel', description: 'New Panel' });
  expect(buildAgentScreens({ panels: [p('pages', { description: 'Edit pages.', routes: [{ pattern: '/:slug', view: 'editor' }], agentEntities: [{ type: 'page', pattern: '/:slug' }] })] }, { defaultReachable: true }))
    .toEqual([{ id: 'pages', label: 'Pages', description: 'Edit pages.', path: '/pages', routeTemplates: ['/pages', '/pages/:slug'], allowedQueryParams: {}, entityTargets: [{ type: 'page', routeTemplate: '/pages/:slug' }] }]);
});

it('uses the host mount path for inherited route templates and withholds parent entity targets from secondary destinations', () => {
  const record = p('library', {
    description: '  Curate library entries.  ',
    nav: { label: 'Media Library' },
    routes: [
      { pattern: '/drafts', view: 'drafts', agentPageId: 'library-drafts' },
      { pattern: '/:item', view: 'detail' },
    ],
    agentEntities: [{ type: 'entry', pattern: '/:item' }],
  });
  const screens = buildAgentScreens({ panels: [record] }, {
    defaultReachable: true, paths: { library: '/studio/media?tab=all', 'library-drafts': '/studio/drafts?state=open' },
  });
  expect(screens).toEqual([
    {
      id: 'library', label: 'Media Library', description: 'Curate library entries.', path: '/studio/media?tab=all',
      routeTemplates: ['/studio/media', '/studio/media/drafts', '/studio/media/:item'], allowedQueryParams: {},
      entityTargets: [{ type: 'entry', routeTemplate: '/studio/media/:item' }],
    },
    {
      id: 'library-drafts', label: 'Library Drafts', description: 'Curate library entries.', path: '/studio/drafts?state=open',
      routeTemplates: ['/studio/drafts', '/studio/media/drafts', '/studio/media/:item'], allowedQueryParams: {}, entityTargets: [],
    },
  ]);
});

it('mounts a root-hosted panel so its route templates do not double the leading slash', () => {
  const home = p('home', { routes: [{ pattern: '/welcome', view: 'welcome' }, { pattern: '', view: 'index' }] });
  expect(buildAgentScreens({ panels: [home] }, { defaultReachable: true, paths: { home: '/?tab=overview' } })).toEqual([{
    id: 'home', label: 'Home', description: 'Manage home.', path: '/?tab=overview',
    routeTemplates: ['/', '/welcome'], allowedQueryParams: {}, entityTargets: [],
  }]);
});
