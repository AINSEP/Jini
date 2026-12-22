import type { ReactNode } from 'react';
import type { AdminNavItem } from '../../core/manifest/rules.js';
import { adminHref } from '../../core/routing/rules.js';
import type { RailTooltipHandlers, SidebarNavProps } from './Sidebar.js';
import { Icon } from './SidebarIcon.js';

export function NavGroupHeading({ label, collapsible, open, panelId, onToggle, canReorder, unlabelledHandleName }: {
  readonly label: string | undefined; readonly collapsible: boolean; readonly open: boolean; readonly panelId: string;
  readonly onToggle: () => void; readonly canReorder?: boolean;
  /** Names the drag handle of a group that has no heading; without it such a group renders nothing. */
  readonly unlabelledHandleName?: string | undefined;
}): ReactNode {
  if (!label) {
    // The minimum height keeps a grab area and a visible focus ring around an element with no text.
    return unlabelledHandleName
      ? <div className="cms-group cms-group-unlabelled" role="group" aria-label={unlabelledHandleName} tabIndex={0} style={{ minHeight: 8 }} />
      : null;
  }
  if (!collapsible) return <div className="cms-group" tabIndex={canReorder ? 0 : undefined}>{label}</div>;
  return (
    // A real `<button>`, not a click-handled `<div>`: keyboard focus, Enter/Space
    // activation, and the button role all come free, and `aria-expanded` only carries its
    // meaning on an element that is actually a control.
    <button
      type="button"
      className={`cms-group cms-group-toggle${open ? '' : ' is-closed'}`}
      aria-expanded={open}
      aria-controls={panelId}
      onClick={onToggle}
    >
      <span>{label}</span>
      <svg className="cms-group-chevron" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M5 7l4 4 4-4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function DisabledSoonItem({ item, soonLabel, canReorder }: {
  readonly item: AdminNavItem; readonly soonLabel: ReactNode; readonly canReorder?: boolean | undefined;
}): ReactNode {
  return (
    <div className="cms-item is-soon" aria-disabled="true" tabIndex={canReorder ? 0 : undefined}>
      <Icon markup={item.icon ?? ''} />
      <span>{item.label}</span>
      {/* Expected to be hidden outright in rail mode rather than shrunk — there is
          nowhere for a badge to sit beside a centered icon, and `is-soon`'s own faint
          color is what keeps the item reading as disabled once the badge is gone. */}
      <span className="soon">{soonLabel}</span>
    </div>
  );
}

function navLinkPresentation({ attributes }: { attributes: AdminNavItem['linkAttributes'] }) {
  const metadata = Object.fromEntries(Object.entries(attributes ?? {}).filter(([name, value]) => {
    if (!/^(?:aria|data)-[a-z0-9_.:-]+$/.test(name) || name === 'aria-current') return false;
    return typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number';
  }));
  return { metadata, hostClass: typeof attributes?.className === 'string' ? ` ${attributes.className}` : '',
    id: typeof attributes?.id === 'string' ? attributes.id : undefined };
}

function NavItemRow({ item, nav, active, href, collapsed, railTooltipProps, canReorder }: {
  readonly item: AdminNavItem; readonly nav: SidebarNavProps; readonly active: boolean; readonly href: string;
  readonly collapsed: boolean; readonly railTooltipProps: (label: string) => RailTooltipHandlers;
  readonly canReorder?: boolean;
}): ReactNode {
  if (nav.renderItem) return <>{nav.renderItem(item, { active, href, collapsed })}</>;
  const soonLabel = nav.soonLabel ?? 'Soon';
  if (item.soon && !item.soonPreviewable) return <DisabledSoonItem item={item} soonLabel={soonLabel} canReorder={canReorder} />;
  const { metadata, hostClass, id } = navLinkPresentation({ attributes: item.linkAttributes });
  // `soonPreviewable`: same real `<a>` as a shipped row (active state, aria-current,
  // rail tooltip, cmd-click/copy-link all work identically) with the `soon` badge kept
  // alongside the label — the announcement stays honest, but the row is no longer inert.
  return (
    <a
      {...metadata}
      className={`cms-item${item.soon ? ' is-soon' : ''}${active ? ' active' : ''}${hostClass}`}
      id={id}
      title={item.title}
      // `AdminNavItem.href` is a route path; the base is applied here so the panel
      // manifest never has to know it. A real URL, so cmd-click and "copy link address"
      // behave normally.
      href={href}
      aria-current={active ? 'page' : undefined}
      {...railTooltipProps(item.label)}
    >
      <Icon markup={item.icon ?? ''} />
      {/* The real accessible name — kept in the DOM and merely clipped visually in rail
          mode, not removed, so the rail stays a set of named links rather than a column
          of unlabelled icons. The portaled tooltip is a *sighted-only* supplement to
          this, never a replacement — a screen reader sees this label, not the portal. */}
      <span>{item.label}</span>
      {item.soon ? <span className="soon">{soonLabel}</span> : null}
    </a>
  );
}

export function NavItemBranch({ item, nav, sidebar, canReorder }: {
  readonly item: AdminNavItem;
  readonly nav: SidebarNavProps;
  readonly sidebar: { readonly activeId: string; readonly base: string; readonly collapsed: boolean;
    readonly routeHref?: (routePath: string) => string;
    readonly railTooltipProps: (label: string) => RailTooltipHandlers };
  readonly canReorder?: boolean;
}): ReactNode {
  const { activeId, base, collapsed, railTooltipProps, routeHref } = sidebar;
  const row = (entry: AdminNavItem, reorder = false) => (
    <NavItemRow item={entry} nav={nav} active={entry.id === activeId}
      href={routeHref?.(entry.href) ?? adminHref({ routePath: entry.href }, { base })} collapsed={collapsed}
      railTooltipProps={railTooltipProps} canReorder={reorder} />
  );
  return (
    <>
      {row(item, canReorder)}
      {item.children?.length ? (
        <ul className="cms-nav-children" aria-label={item.label}>
          {item.children.map((child) => <li key={child.id}>{row(child)}</li>)}
        </ul>
      ) : null}
    </>
  );
}
