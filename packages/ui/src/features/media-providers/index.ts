export { createFakeMediaProvidersPort, type FakeMediaProvidersPortOptions } from './dependencies.js';
export type { AnyMediaProvidersPort, MediaProviderFields, MediaProviderRowsPort, MediaProvidersPort, MediaProviderCatalogPolicy } from './ports.js';
export {
  hasAnyConfiguredProvider,
  hasRecoverableFields,
  isEntryPresent,
  isMarkerOnlyEntry,
  maskedKeyLabel,
  mergeDaemonProviders,
  resolveProviderBaseUrl,
  shouldSyncLocalProvidersToDaemon,
  sortProvidersByConfigured,
  isProviderBaseUrlInvalid,
  invalidBaseUrlProviderIds,
} from './rules.js';
export type {
  MediaProviderCredentials,
  MediaProviderMap,
  MediaProviderOption,
  MediaProvidersLoadState,
  MediaProvidersSaveState,
} from './types.js';

export { useMediaProvidersTab } from './react/hooks/useMediaProvidersTab.js';
export type {
  MediaProviderEditPatch,
  UseMediaProvidersTabOptions,
  UseMediaProvidersTabResult,
} from './react/hooks/useMediaProvidersTab.js';
export { MediaProvidersTab } from './react/components/MediaProvidersTab.js';
export type { MediaProvidersTabProps } from './react/components/MediaProvidersTab.js';
