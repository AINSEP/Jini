/** @file The built-in tabs. Spread them into `tabs` to add your own around them. */

import { useState } from 'react';
import { AddConnector } from './AddConnector.js';
import { InstalledList } from './InstalledList.js';
import type { ConnectorsTab, ConnectorsTabContext } from './tabs.js';

function ConnectorsView({ context }: { context: ConnectorsTabContext }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      {context.slots?.beforeList}
      {/* The open dialog covers the page, so failures show there instead. */}
      <InstalledList context={context} showFailures={!adding} />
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
