/** @file The built-in tabs. Spread them into `tabs` to add your own around them. */

import { useState } from 'react';
import { AddConnector } from './AddConnector.js';
import { InstalledList } from './InstalledList.js';
import { InstallerAlert } from './InstallerAlert.js';
import type { ConnectorsTab, ConnectorsTabContext } from './tabs.js';

function ConnectorsView({ context }: { context: ConnectorsTabContext }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      {/* The open dialog covers the page, so the alert moves into it. */}
      {adding ? null : <InstallerAlert installer={context.installer} copy={context.copy} errorText={context.errorText} />}
      {context.slots?.beforeList}
      <InstalledList context={context} />
      <AddConnector context={context} open={adding} onOpenChange={setAdding} />
    </>
  );
}

export const connectorsTab: ConnectorsTab = {
  id: 'connectors',
  label: (copy) => copy.connectorsTabLabel,
  render: (context) => <ConnectorsView context={context} />,
};

export const defaultConnectorsTabs: readonly ConnectorsTab[] = [connectorsTab];
