import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sidebar, useSidebar, type SidebarContextValue } from '../Sidebar.js';
import { buildNav, resolvePanels } from '../../../core/manifest/rules.js';
import type { AdminPanel } from '../../../core/manifest/types.js';

const panels: AdminPanel<null>[] = [
  { id: 'dashboard', description: 'Manage dashboard.', render: null, nav: { label: 'Dashboard', icon: '<path d="M1 1" />' } },
  { id: 'posts', description: 'Manage posts.', render: null, nav: { label: 'Posts', group: 'Content', order: 1 } },
  { id: 'media', description: 'Manage media.', render: null, nav: { label: 'Media', group: 'Content', order: 2 } },
  { id: 'billing', description: 'Manage billing.', render: null, nav: { label: 'Billing', group: 'Content', order: 3, soon: true } },
];

const groups = buildNav({ panels });

/** The full composition, as a host would write it. Individual tests compose less on purpose. */
function renderSidebar(
  overrides: {
    activeId?: string;
    base?: string;
    open?: boolean;
    railStorageKey?: string;
    onClose?: () => void;
    footer?: ReactNode;
  } = {},
) {
  const onClose = overrides.onClose ?? vi.fn();
  const result = render(
    <Sidebar
      activeId={overrides.activeId ?? 'posts'}
      {...(overrides.base === undefined ? {} : { base: overrides.base })}
      open={overrides.open ?? false}
      {...(overrides.railStorageKey === undefined ? {} : { railStorageKey: overrides.railStorageKey })}
    >
      <Sidebar.MobileHeader onClose={onClose} />
      <Sidebar.Nav groups={groups} />
      <Sidebar.Footer>
        <Sidebar.RailToggle />
        {overrides.footer}
      </Sidebar.Footer>
    </Sidebar>,
  );
  return { ...result, onClose };
}

beforeEach(() => {
  localStorage.clear();
});

describe('Sidebar composition', () => {
  it('renders only the parts the host composed — nothing is mandatory', () => {
    render(
      <Sidebar activeId="posts">
        <Sidebar.Nav groups={groups} />
      </Sidebar>,
    );
    expect(screen.getByRole('link', { name: 'Posts' })).toBeInTheDocument();
    // No mobile header, no footer, no rail toggle — the host did not ask for them.
    expect(screen.queryByRole('button', { name: 'Close navigation' })).toBeNull();
    expect(screen.queryByRole('button', { name: /sidebar/i })).toBeNull();
    expect(document.querySelector('.cms-foot')).toBeNull();
  });

  it('lets the host order and interleave its own children', () => {
    render(
      <Sidebar activeId="posts">
        <div data-testid="workspace-switcher">Acme</div>
        <Sidebar.Nav groups={groups} />
      </Sidebar>,
    );
    const nav = screen.getByRole('navigation', { name: 'Admin' });
    expect(nav.children[0]).toHaveAttribute('data-testid', 'workspace-switcher');
  });

  it('throws a named error when a part is used outside a Sidebar', () => {
    // Runtime rather than compile-time, by design — see the component's file header.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Sidebar.Nav groups={groups} />)).toThrow(/must be rendered inside a <Sidebar>/);
    vi.restoreAllMocks();
  });

  it('exposes rail state and tooltip handlers to a host component via useSidebar', () => {
    function HostLogout() {
      const { collapsed, railTooltipProps } = useSidebar();
      return (
        <button type="button" className="cms-logout" data-collapsed={collapsed} {...railTooltipProps('Log out')}>
          Log out
        </button>
      );
    }
    render(
      <Sidebar activeId="posts">
        <Sidebar.Nav groups={groups} />
        <Sidebar.Footer>
          <Sidebar.RailToggle />
          <HostLogout />
        </Sidebar.Footer>
      </Sidebar>,
    );
    const logout = screen.getByRole('button', { name: 'Log out' });
    expect(logout).toHaveAttribute('data-collapsed', 'false');

    // A host's own button still gets rail tooltips — that behavior is not lost by the button not
    // being ours, which is the whole point of exporting the context.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(logout).toHaveAttribute('data-collapsed', 'true');
    fireEvent.mouseEnter(logout);
    expect(document.querySelector('.cms-tooltip-portal')?.textContent).toBe('Log out');
  });
});

describe('Sidebar.Nav', () => {
  it('nests only permitted direct children under their visible parent', () => {
    const nested = [
      { id: 'late', description: 'Late', render: null, nav: { label: 'Late', parentId: 'posts', order: 2 } },
      { id: 'first', description: 'First', render: null, nav: { label: 'First', parentId: 'posts', order: 1 } },
      { id: 'denied', description: 'Denied', render: null, permissions: ['admin'], nav: { label: 'Denied', parentId: 'posts' } },
      { id: 'orphan', description: 'Orphan', render: null, nav: { label: 'Orphan', parentId: 'denied' } },
      { id: 'grandchild', description: 'Grandchild', render: null, nav: { label: 'Grandchild', parentId: 'first' } },
      ...panels,
    ];
    const groups = buildNav({ panels: resolvePanels({ panels: nested }, { capabilities: [] }) });
    render(<Sidebar activeId="first"><Sidebar.Nav groups={groups} /></Sidebar>);
    const posts = screen.getByRole('link', { name: 'Posts' });
    const list = screen.getByRole('list', { name: 'Posts' });
    expect(posts.nextElementSibling).toBe(list);
    expect(within(list).getAllByRole('link').map((link) => link.textContent)).toEqual(['First', 'Late']);
    expect(within(list).getByRole('link', { name: 'First' })).toHaveAttribute('aria-current', 'page');
    expect(posts).not.toHaveAttribute('aria-current');
    expect(screen.queryByText(/^(Denied|Orphan|Grandchild)$/)).toBeNull();
  });

  it('does not promote grandchildren or children of routable panels without a nav entry', () => {
    const groups = buildNav({ panels: [
      ...panels,
      { id: 'child', description: 'Child', render: null, nav: { label: 'Child', parentId: 'posts' } },
      { id: 'grandchild', description: 'Grandchild', render: null, nav: { label: 'Grandchild', parentId: 'child' } },
      { id: 'unlisted', description: 'Unlisted parent', render: null },
      { id: 'unlisted-child', description: 'Unlisted child', render: null,
        nav: { label: 'Unlisted child', parentId: 'unlisted' } },
    ] });
    render(<Sidebar activeId="grandchild"><Sidebar.Nav groups={groups} /></Sidebar>);
    expect(within(screen.getByRole('list', { name: 'Posts' })).getByRole('link', { name: 'Child' }))
      .toHaveAttribute('href', '/admin/child');
    expect(screen.queryByRole('link', { name: /^(Grandchild|Unlisted child)$/ })).toBeNull();
  });

  it('preserves safe host link attributes without overriding the route or current page', () => {
    const onClick = vi.fn();
    const linkAttributes = { id: 'posts-nav', className: 'host-nav', 'data-tour': 'posts',
      'aria-describedby': 'help', 'aria-current': 'step', href: '/wrong', onClick };
    const attributed = buildNav({ panels: [{
      id: 'posts', description: 'Posts', render: null,
      nav: { label: 'Posts', title: 'Manage posts', linkAttributes },
    }] });
    render(<Sidebar activeId="posts"><Sidebar.Nav groups={attributed} /></Sidebar>);
    const link = screen.getByRole('link', { name: 'Posts' });
    expect(link).toHaveAttribute('title', 'Manage posts');
    expect(link).toHaveAttribute('id', 'posts-nav');
    expect(link).toHaveClass('cms-item', 'active', 'host-nav');
    expect(link).toHaveAttribute('data-tour', 'posts');
    expect(link).toHaveAttribute('aria-describedby', 'help');
    expect(link).toHaveAttribute('href', '/admin/posts');
    expect(link).toHaveAttribute('aria-current', 'page');
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(link, { ctrlKey: true });
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders the groups buildNav produced, ungrouped row first', () => {
    renderSidebar();
    expect(screen.getAllByText('Content')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Posts' })).toBeInTheDocument();
  });

  it('applies the admin base to each route path', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/admin/');
    expect(screen.getByRole('link', { name: 'Posts' })).toHaveAttribute('href', '/admin/posts');
  });

  it('honours a host-supplied base rather than hardcoding /admin', () => {
    renderSidebar({ base: '/manage' });
    expect(screen.getByRole('link', { name: 'Posts' })).toHaveAttribute('href', '/manage/posts');
  });

  it('marks the active item with aria-current', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: 'Posts' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Media' })).not.toHaveAttribute('aria-current');
  });

  it('renders a `soon` item as a disabled non-link', () => {
    renderSidebar();
    expect(screen.queryByRole('link', { name: /Billing/ })).toBeNull();
    const soon = screen.getByText('Billing').closest('.cms-item');
    expect(soon).toHaveAttribute('aria-disabled', 'true');
    expect(within(soon as HTMLElement).getByText('Soon')).toBeInTheDocument();
  });

  it('renders a `soon` + `soonPreviewable` item as a real link, badge kept', () => {
    // Own fixture rather than the shared `panels`/`groups` above: adding a second `soon` item to
    // the shared one would give the "override the soon badge text" test two "Coming soon" matches
    // for a `getByText` that expects one.
    const previewablePanels: AdminPanel<null>[] = [
      { id: 'posts', description: 'Manage posts.', render: null, nav: { label: 'Posts' } },
      { id: 'deployment', description: 'Manage deployment.', render: null, nav: { label: 'Deployment', soon: true, soonPreviewable: true } },
    ];
    render(
      <Sidebar activeId="posts">
        <Sidebar.Nav groups={buildNav({ panels: previewablePanels })} />
      </Sidebar>,
    );
    const link = screen.getByRole('link', { name: /Deployment/ });
    expect(link).toHaveAttribute('href', '/admin/deployment');
    expect(link).not.toHaveAttribute('aria-disabled');
    expect(within(link).getByText('Soon')).toBeInTheDocument();
  });

  it('tolerates a nav entry with no icon', () => {
    // `AdminNavEntry.icon` is optional so a panel can be listed before anyone has drawn it one.
    expect(() => renderSidebar()).not.toThrow();
    expect(screen.getByRole('link', { name: 'Posts' })).toBeInTheDocument();
  });

  it('renders a legitimate multi-shape icon but drops anything that could execute', () => {
    // `AdminNavEntry.icon` is host-authored today, but the same field is the seam a future
    // descriptor-driven panel would fill — so it has to survive markup nobody reviewed. This
    // mixes a real icon (grouped path + circle, matching the documented "inner SVG markup"
    // contract) with every injection shape `dangerouslySetInnerHTML` used to accept.
    const hostileIcon =
      '<g transform="translate(1,1)"><path d="M1 1 L9 9" /><circle cx="9" cy="9" r="2" /></g>' +
      '<script>window.__pwned = true;</script>' +
      '<image href="javascript:window.__pwned = true" />' +
      '<path d="M2 2" onclick="window.__pwned = true" style="background:url(javascript:0)" />' +
      '<foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="window.__pwned = true" /></body></foreignObject>';
    const hostilePanels: AdminPanel<null>[] = [
      { id: 'posts', description: 'Manage posts.', render: null, nav: { label: 'Posts', icon: hostileIcon } },
    ];
    const { container } = render(
      <Sidebar activeId="posts">
        <Sidebar.Nav groups={buildNav({ panels: hostilePanels })} />
      </Sidebar>,
    );
    // Scoped to the icon's own `<svg>` — the row's `<a href="...">` legitimately has an `href`,
    // so asserting against the whole container would conflate that with the sanitizer's job.
    const icon = container.querySelector('svg');
    expect(icon).not.toBeNull();

    // The legitimate shapes are still there.
    expect(icon!.querySelector('g[transform="translate(1,1)"] > path[d="M1 1 L9 9"]')).not.toBeNull();
    expect(icon!.querySelector('g > circle[cx="9"][cy="9"][r="2"]')).not.toBeNull();

    // None of the injection vectors made it into the DOM.
    expect(icon!.querySelector('script')).toBeNull();
    expect(icon!.querySelector('image')).toBeNull();
    expect(icon!.querySelector('foreignObject')).toBeNull();
    expect(icon!.querySelector('[onclick]')).toBeNull();
    expect(icon!.querySelector('[style]')).toBeNull();
    expect(icon!.querySelector('[href]')).toBeNull();
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
  });

  it('gives each section an items container id from its label, or its position when ungrouped', () => {
    const { container } = renderSidebar();
    const ids = Array.from(container.querySelectorAll('.cms-section-items')).map((section) => section.id);
    expect(ids[0]).toBe('cms-section-top-0');
    expect(ids.slice(1).every((id) => /^cms-section-[a-z0-9-]+$/.test(id) && id !== 'cms-section-top-0')).toBe(true);
  });

  it('drops malformed icon markup but keeps the row and its label', () => {
    const brokenPanels: AdminPanel<null>[] = [{ id: 'posts', description: 'Manage posts.', render: null, nav: { label: 'Posts', icon: '<path d="M1 1"' } }];
    const { container } = render(
      <Sidebar activeId="posts">
        <Sidebar.Nav groups={buildNav({ panels: brokenPanels })} />
      </Sidebar>,
    );
    expect(screen.getByRole('link', { name: 'Posts' })).toBeInTheDocument();
    expect(container.querySelector('svg')!.children).toHaveLength(0);
  });

  it('hands rendering to renderItem when supplied, with active/href/collapsed precomputed', () => {
    const seen: Array<{ id: string; active: boolean; href: string; collapsed: boolean }> = [];
    render(
      <Sidebar activeId="posts">
        <Sidebar.Nav
          groups={groups}
          renderItem={(item, ctx) => {
            seen.push({ id: item.id, ...ctx });
            return <span data-testid={`custom-${item.id}`}>{item.label}</span>;
          }}
        />
      </Sidebar>,
    );
    expect(screen.getByTestId('custom-posts')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(seen.find((s) => s.id === 'posts')).toEqual({
      id: 'posts',
      active: true,
      href: '/admin/posts',
      collapsed: false,
    });
  });

  it('lets the host override the soon badge text', () => {
    render(
      <Sidebar activeId="posts">
        <Sidebar.Nav groups={groups} soonLabel="Coming soon" />
      </Sidebar>,
    );
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
    expect(screen.queryByText('Soon')).toBeNull();
  });
});

describe('Sidebar.MobileHeader', () => {
  it('adds is-open only while open, and focuses the close control on the open transition', () => {
    const onClose = vi.fn();
    const { rerender } = renderSidebar({ onClose });
    expect(screen.getByRole('navigation', { name: 'Admin' }).className).not.toContain('is-open');

    rerender(
      <Sidebar activeId="posts" open>
        <Sidebar.MobileHeader onClose={onClose} />
        <Sidebar.Nav groups={groups} />
      </Sidebar>,
    );
    expect(screen.getByRole('navigation', { name: 'Admin' }).className).toContain('is-open');
    const close = screen.getByRole('button', { name: 'Close navigation' });
    expect(close).toHaveFocus();

    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('takes an overridable title and close label', () => {
    render(
      <Sidebar activeId="posts">
        <Sidebar.MobileHeader onClose={vi.fn()} title="Sections" closeLabel="Dismiss menu" />
      </Sidebar>,
    );
    expect(screen.getByText('Sections')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss menu' })).toBeInTheDocument();
  });
});

describe('Sidebar rail', () => {
  it('toggles the rail class and reports state through aria-expanded', () => {
    renderSidebar();
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(toggle);
    expect(screen.getByRole('navigation', { name: 'Admin' }).className).toContain('is-rail');
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('draws a different toggle icon for the expanded and collapsed rail', () => {
    renderSidebar();
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
    const before = toggle.querySelector('svg')?.innerHTML;

    fireEvent.click(toggle);
    expect(toggle).toHaveAccessibleName('Expand sidebar');
    expect(toggle.querySelector('svg')?.innerHTML).not.toBe(before);
  });

  it('shows a portaled tooltip on hover only once collapsed', () => {
    renderSidebar();
    const posts = screen.getByRole('link', { name: 'Posts' });

    fireEvent.mouseEnter(posts);
    expect(document.querySelector('.cms-tooltip-portal')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    fireEvent.mouseEnter(posts);
    expect(document.querySelector('.cms-tooltip-portal')?.textContent).toBe('Posts');

    fireEvent.mouseLeave(posts);
    expect(document.querySelector('.cms-tooltip-portal')).toBeNull();
  });

  it('shows the collapsed-rail tooltip on keyboard focus and hides it on blur', () => {
    renderSidebar();
    const posts = screen.getByRole('link', { name: 'Posts' });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    fireEvent.focus(posts);
    expect(document.querySelector('.cms-tooltip-portal')?.textContent).toBe('Posts');
    fireEvent.blur(posts);
    expect(document.querySelector('.cms-tooltip-portal')).toBeNull();
  });

  it('drops a showing tooltip when the rail state changes underneath it', () => {
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    fireEvent.mouseEnter(screen.getByRole('link', { name: 'Posts' }));
    expect(document.querySelector('.cms-tooltip-portal')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(document.querySelector('.cms-tooltip-portal')).toBeNull();
  });

  it('keeps the label in the DOM in rail mode, so items stay named links', () => {
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(screen.getByRole('link', { name: 'Posts' })).toBeInTheDocument();
  });

  it('persists under a host-supplied storage key', () => {
    renderSidebar({ railStorageKey: 'host-rail-key' });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(localStorage.getItem('host-rail-key')).toBe('1');
  });

  it('takes overridable toggle labels', () => {
    render(
      <Sidebar activeId="posts">
        <Sidebar.RailToggle expandLabel="Open rail" collapseLabel="Shrink rail" />
      </Sidebar>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Shrink rail' }));
    expect(screen.getByRole('button', { name: 'Open rail' })).toBeInTheDocument();
  });
});

describe('Sidebar root', () => {
  it('takes an overridable landmark label, id and className', () => {
    render(
      <Sidebar activeId="posts" label="Site admin" id="my-nav" className="tight">
        <Sidebar.Nav groups={groups} />
      </Sidebar>,
    );
    const nav = screen.getByRole('navigation', { name: 'Site admin' });
    expect(nav).toHaveAttribute('id', 'my-nav');
    expect(nav.className).toContain('tight');
    expect(nav.className).toContain('cms-nav');
  });
});


describe('Sidebar hook overrides', () => {
  const state: SidebarContextValue = {
    activeId: 'media', base: '/injected', collapsed: false, open: true,
    toggleRail: vi.fn(), railTooltipProps: () => ({
      onMouseEnter: vi.fn(), onMouseLeave: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn(),
    }),
  };

  it('uses the root rail override independently of stored state', () => {
    render(<Sidebar activeId="posts" useSidebarRailHook={() => ({ collapsed: true, toggle: vi.fn() })} />);
    expect(screen.getByRole('navigation')).toHaveClass('is-rail');
  });

  it('uses the header override for drawer focus and the toggle override for actions', () => {
    const toggleRail = vi.fn();
    render(<Sidebar activeId="posts">
      <Sidebar.MobileHeader onClose={vi.fn()} useSidebarHook={() => state} />
      <Sidebar.RailToggle useSidebarHook={() => ({ ...state, collapsed: true, toggleRail })} />
    </Sidebar>);
    expect(screen.getByRole('button', { name: 'Close navigation' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(toggleRail).toHaveBeenCalledOnce();
  });

  it('uses injected navigation state and injected sections for visibility', () => {
    const toggle = vi.fn();
    render(<Sidebar activeId="posts"><Sidebar.Nav groups={groups} collapsibleGroups={['Content']}
      useSidebarHook={() => state} useNavSectionsHook={() => ({ isOpen: () => false, toggle })} />
    </Sidebar>);
    expect(document.querySelector('#cms-section-content')).toHaveAttribute('hidden');
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/injected/');
    expect(document.querySelector('a[aria-current="page"]')).toHaveTextContent('Media');
    fireEvent.click(screen.getByRole('button', { name: 'Content' }));
    expect(toggle).toHaveBeenCalledWith({ groupLabel: 'Content' });
  });
});
