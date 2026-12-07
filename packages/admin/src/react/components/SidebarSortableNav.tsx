import { observed } from '@jini-ai/core/errors/idioms';
import { useId, type ReactNode } from 'react';
import type { AdminNavItem } from '../../core/manifest/rules.js';
import { adminHref } from '../../core/routing/rules.js';
import type { NavSections } from '../hooks/use-nav-sections.js';
import type { SidebarCustomizationContentProps } from './Sidebar.js';
import { NavGroupHeading, NavItemRow } from './SidebarNavRows.js';
import type { SidebarCustomizationKit, SortableTranslate } from './sidebar-customization-kit.js';
import type { IdentifiedSidebarGroup } from './sidebar-group-ids.js';
import type { SidebarCustomizationState } from './use-sidebar-customization.js';

interface SortableNavProps extends Pick<SidebarCustomizationContentProps, 'nav' | 'sidebar' | 'sections'> {
  kit: SidebarCustomizationKit;
  state: SidebarCustomizationState;
  translate: SortableTranslate | undefined;
}

interface GroupRender {
  props: SortableNavProps;
  group: IdentifiedSidebarGroup;
  panelId: string;
  enabled: boolean;
  hidden: ReadonlySet<string>;
}

function sortableItem(item: AdminNavItem, { props: { nav, sidebar, kit: { SortableItem } }, enabled }: GroupRender): ReactNode {
  return (
    <SortableItem key={item.id} id={item.id} label={item.label}>
      <NavItemRow item={item} nav={nav} active={item.id === sidebar.activeId}
        href={adminHref({ routePath: item.href }, { base: sidebar.base })} collapsed={sidebar.collapsed}
        railTooltipProps={sidebar.railTooltipProps} canReorder={enabled} />
    </SortableItem>
  );
}

function sortableGroup(args: GroupRender): ReactNode {
  const { props: { nav, sidebar, sections, translate, kit: { SortableGroup } }, group, panelId, enabled, hidden } = args;
  const { id, label } = group;
  const collapsible = label !== undefined && !sidebar.collapsed && (nav.collapsibleGroups ?? []).includes(label);
  const open = !collapsible || sections.isOpen({ groupLabel: label });
  const name = label ?? translate?.('Ungrouped') ?? 'Ungrouped';
  const header = <NavGroupHeading label={enabled ? name : label} collapsible={collapsible} open={open} panelId={panelId}
    onToggle={() => { if (label !== undefined) sections.toggle({ groupLabel: label }); }} canReorder={enabled} />;
  return (
    <SortableGroup key={id} id={id} label={name} header={header} collapsed={!open} className="cms-section"
      itemsProps={{ id: panelId, className: 'cms-section-items' }}>
      {group.items.filter((item) => !hidden.has(item.id)).map((item) => sortableItem(item, args))}
    </SortableGroup>
  );
}

export function SidebarSortableNav(props: SortableNavProps): ReactNode {
  const prefix = useId();
  const { nav, sidebar, state, translate, kit: { SortableGroups } } = props;
  const enabled = state.ready && !sidebar.collapsed;
  const hidden = new Set(state.prefs.hiddenItemIds);
  return (
    <SortableGroups order={state.prefs.order} label={translate?.('Sidebar order') ?? 'Sidebar order'} translate={translate} disabled={!enabled}
      onOrderChange={(_order, { command }) => observed({ promise: state.apply({ type: 'sort', command }) })}>
      {nav.groups.map((group, index) => sortableGroup({
        props, group, panelId: prefix + '-section-' + index, enabled, hidden,
      }))}
    </SortableGroups>
  );
}
