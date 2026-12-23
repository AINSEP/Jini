import { Suspense, useState } from 'react';
import { TabBar, Notice, Spinner } from '../../../react/kit.js';
import type { ComponentType } from 'react';
import type { AdminTabViewProps } from '../../../core/react/bind-react.js';
import type { ModulePageProps } from '@jini-ai/core/contracts/admin-module';
import { SECURITY_TAB_BAR_HANDLE, type useSecurityPage, type SecurityTabIcons } from '../hooks/SecurityPage.hooks.js';
/** The shell passes this page its tabs as renderable components. */
type TabbedPageProps = ModulePageProps<ComponentType<AdminTabViewProps>>;
type SecurityView = ReturnType<typeof useSecurityPage>;
function SecurityHeader({ vm }: { vm: SecurityView }) {
  return <header data-jini-part="security.header"><p className="jini-page-kicker">{vm.kicker}</p><h1>{vm.title}</h1><p className="jini-page-description">{vm.description}</p></header>;
}
/** The hook is a required input: the module's view binding supplies it. */
export function SecurityPage({ useSecurityPageHook, ...props }: TabbedPageProps & { tabIcons?: SecurityTabIcons; useSecurityPageHook: (props: TabbedPageProps & { tabIcons?: SecurityTabIcons }) => SecurityView }) {
  const vm = useSecurityPageHook(props);
  const [tabFailed, setTabFailed] = useState(false);
  return (
    <section data-jini-part="security.page">
      <SecurityHeader vm={vm} />
      {vm.denied ? <Notice tone="danger">{vm.deniedLabel}</Notice> : <>
        {vm.ownerControls != null && (
          <div data-jini-part="security.owner-controls" hidden={tabFailed}
            style={tabFailed ? { display: 'none' } : undefined}>{vm.ownerControls}</div>
        )}
        {vm.tabs.length > 1 && <TabBar ariaLabel={vm.tabsLabel} tabs={vm.tabs} activeId={vm.active}
          onChange={(value) => vm.onValueChange({ value })} containerHandle={SECURITY_TAB_BAR_HANDLE} />}
        <Suspense fallback={<Spinner label={vm.loadingLabel} />}>
          {vm.ActiveTab && (
            <vm.ActiveTab key={vm.active} params={vm.params} permissions={vm.permissions} onLoadFailureChange={setTabFailed} />
          )}
        </Suspense>
      </>}
    </section>
  );
}
