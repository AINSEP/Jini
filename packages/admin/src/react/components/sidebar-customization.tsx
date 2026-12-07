import type { SortableTranslate } from '@jini-ai/ui/sortable/react';
import { useMemo, type ReactNode } from 'react';
import { Sidebar, type SidebarCustomization, type SidebarCustomizationContentProps } from './Sidebar.js';
import { SidebarLinks } from './SidebarLinks.js';
import { SidebarSortableNav } from './SidebarSortableNav.js';
import type { SidebarAgentOptions } from './sidebar-commands.js';
import type { SidebarGroupId } from './sidebar-group-ids.js';
import type { SidebarPreferencesPort } from './sidebar-preferences.js';
import { useSidebarCustomization } from './use-sidebar-customization.js';

export type { SidebarAgentOptions } from './sidebar-commands.js';
export type { SidebarPreferences, SidebarPreferencesPort } from './sidebar-preferences.js';

export interface SidebarCustomizationOptions {
  readonly port: SidebarPreferencesPort;
  readonly getGroupId?: SidebarGroupId;
  readonly translate?: SortableTranslate;
  readonly agent?: SidebarAgentOptions;
}

function SidebarCustomizationContent({
  options, useSidebarCustomizationHook = useSidebarCustomization, nav, sidebar, sections, useSidebarHook, expandLabel, collapseLabel, footer,
}: SidebarCustomizationContentProps & {
  options: SidebarCustomizationOptions;
  useSidebarCustomizationHook?: typeof useSidebarCustomization;
}): ReactNode {
  const { groups } = nav;
  const { translate } = options;
  const defaults = useMemo(() => groups.map(({ id, items }) => ({ id, items: items.map((item) => item.id) })), [groups]);
  const state = useSidebarCustomizationHook({ port: options.port, agent: options.agent, defaults });
  return (
    <>
      <SidebarSortableNav nav={nav} sidebar={sidebar} sections={sections} state={state} translate={translate} />
      {state.notice && <p className="jini-admin-sidebar-notice" role="alert">{state.notice}</p>}
      <Sidebar.Footer>
        <div className="jini-admin-sidebar-controls" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: sidebar.collapsed ? 'center' : 'space-between' }}>
          {!sidebar.collapsed && <SidebarLinks groups={groups} state={state} translate={translate} />}
          <Sidebar.RailToggle {...(expandLabel === undefined ? {} : { expandLabel })}
            {...(collapseLabel === undefined ? {} : { collapseLabel })} useSidebarHook={useSidebarHook} />
        </div>
        {footer}
      </Sidebar.Footer>
    </>
  );
}

/** Bind the optional sortable and agent runtime once per host preference scope. */
export function createSidebarCustomization(options: SidebarCustomizationOptions, _optional: Record<string, never> = {}): SidebarCustomization {
  const Content = (props: SidebarCustomizationContentProps): ReactNode => <SidebarCustomizationContent {...props} options={options} />;
  return { Content, getGroupId: options.getGroupId };
}
