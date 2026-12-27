import { useMemo, type ReactNode } from 'react';
import { useAdminKit } from '../kit.js';
import { Sidebar, type SidebarCustomization, type SidebarCustomizationContentProps } from './Sidebar.js';
import { SidebarLinks, type SidebarLinksOptions } from './SidebarLinks.js';
import { SidebarSortableNav } from './SidebarSortableNav.js';
import type { SidebarAgentOptions } from './sidebar-commands.js';
import type { SidebarCustomizationKit, SortableTranslate } from './sidebar-customization-kit.js';
import type { SidebarGroupId } from './sidebar-group-ids.js';
import type { SidebarPreferencesPort } from './sidebar-preferences.js';
import { useSidebarCustomization } from './use-sidebar-customization.js';

export type { SidebarAgentOptions } from './sidebar-commands.js';
export type { SidebarCustomizationKit } from './sidebar-customization-kit.js';
export type { SidebarPreferences, SidebarPreferencesPort } from './sidebar-preferences.js';

export interface SidebarCustomizationOptions extends SidebarLinksOptions {
  readonly port: SidebarPreferencesPort;
  readonly getGroupId?: SidebarGroupId;
  readonly translate?: SortableTranslate;
  readonly agent?: SidebarAgentOptions;
  /** Show a change only after `port.save` resolves; a failed save leaves the sidebar as it was.
   * Omit to show a change at once. */
  readonly durable?: boolean;
}

type CustomizationProps = SidebarCustomizationContentProps & { options: SidebarCustomizationOptions };

function SidebarCustomizationContent({
  options, kit, useSidebarCustomizationHook = useSidebarCustomization, nav, sidebar, sections, useSidebarHook, expandLabel, collapseLabel, footer,
}: CustomizationProps & {
  kit: SidebarCustomizationKit;
  useSidebarCustomizationHook?: typeof useSidebarCustomization;
}): ReactNode {
  const { groups } = nav;
  const { translate } = options;
  const defaults = useMemo(() => groups.map(({ id, items }) => ({ id, items: items.map((item) => item.id) })), [groups]);
  const state = useSidebarCustomizationHook({
    port: options.port, agent: options.agent, defaults, model: kit, useSerialWritesHook: kit.useSerialWrites,
  }, { durable: options.durable });
  return (
    <>
      <SidebarSortableNav nav={nav} sidebar={sidebar} sections={sections} state={state} translate={translate} kit={kit} />
      {state.notice && <p className="jini-admin-sidebar-notice" role="alert">{state.notice}</p>}
      <Sidebar.Footer>
        <div className="jini-admin-sidebar-controls">
          {!sidebar.collapsed && <SidebarLinks groups={groups} state={state} translate={translate}
            {...(options.linksScroll === undefined ? {} : { linksScroll: options.linksScroll })}
            {...(options.Checkbox === undefined ? {} : { Checkbox: options.Checkbox })} />}
          <Sidebar.RailToggle {...(expandLabel === undefined ? {} : { expandLabel })}
            {...(collapseLabel === undefined ? {} : { collapseLabel })} useSidebarHook={useSidebarHook} />
        </div>
        {footer}
      </Sidebar.Footer>
    </>
  );
}

function SidebarCustomizationFromHost({
  useAdminKitHook = useAdminKit, ...props
}: CustomizationProps & { useAdminKitHook?: typeof useAdminKit }): ReactNode {
  const kit = useAdminKitHook().sidebarCustomization;
  if (!kit) throw new TypeError('Provide a sidebar customization kit in AdminKit or when creating the sidebar binding.');
  return <SidebarCustomizationContent {...props} kit={kit} />;
}

/** Bind the optional sortable and agent runtime once per host preference scope. */
export function createSidebarCustomization(
  options: SidebarCustomizationOptions, { kit }: { readonly kit?: SidebarCustomizationKit } = {},
): SidebarCustomization {
  // Standalone sidebars can bind just these pieces without mounting the whole admin provider.
  const Content = (props: SidebarCustomizationContentProps): ReactNode => kit
    ? <SidebarCustomizationContent {...props} options={options} kit={kit} />
    : <SidebarCustomizationFromHost {...props} options={options} />;
  return { Content, getGroupId: options.getGroupId };
}
