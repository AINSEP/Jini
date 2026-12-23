/** @file English defaults for the optional copy keys, so a host supplies only what it rewords. */

import type { ConnectorListing, ConnectorsCopy } from '../ports/index.js';

export type ResolvedConnectorsCopy = Required<Omit<ConnectorsCopy, 'disabledStatus'>> & Pick<ConnectorsCopy, 'disabledStatus'>;

export const defaultConnectorLabels = {
  retryAction: 'Retry',
  checkSignInAction: 'Check sign-in status',
  connectorsTabLabel: 'Connectors',
  viewsLabel: 'Connector views',
  addConnectorAction: 'Add connector',
  manageConnectorsAction: 'Manage connectors',
  noneAddedState: 'No connectors added yet',
  enabledLabel: 'Enabled',
  disabledStatus: 'Turned off',
  closeAction: 'Close',
  configInputLabel: 'MCP URL or JSON configuration',
  previewAction: 'Preview',
  localCommandLabel: 'Local command',
  savingAction: 'Saving…',
  saveToFolderAction: 'Save to your folder',
  cancelAction: 'Cancel',
  loadMoreAction: 'Load more',
  curatedSourceLabel: 'Curated',
  folderSourceLabel: 'Your folder',
  registrySourceLabel: 'Registry',
  urlSourceLabel: 'Pasted URL',
  signedInStatus: 'Signed in',
  offlineStatus: 'Offline',
  errorStatus: 'Error',
  checkingStatus: 'Checking…',
} satisfies Partial<ConnectorsCopy>;

export function resolveCopy(copy: ConnectorsCopy): ResolvedConnectorsCopy {
  return { ...defaultConnectorLabels, ...copy };
}

const SOURCE_KEYS = {
  curated: 'curatedSourceLabel',
  folder: 'folderSourceLabel',
  registry: 'registrySourceLabel',
  url: 'urlSourceLabel',
} as const;

export function sourceLabel(source: ConnectorListing['source'], copy: ResolvedConnectorsCopy): string {
  return copy[SOURCE_KEYS[source]];
}
