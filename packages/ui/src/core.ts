// Framework-free rules and contracts used by hosts. Feature entries own the wider APIs.
export { ACCENT_SWATCH_PRESETS } from './features/appearance/constants.js';
export {
  groupPresets,
  isProviderConfigured,
  nextConfigForPresetSelect,
  resolveSelectedPreset,
} from './features/execution/rules.js';
export type { FolderPathDropPort } from './features/folder-path-drop/ports.js';
export type {
  CaptureFolderPathDropInput,
  FolderPathDropEvent,
  FolderPathDropInsertTarget,
  FolderPathDropInsertTargetRef,
} from './features/folder-path-drop/types.js';
export {
  captureFolderPathDrop,
  folderPathsFromDataTransfer,
  formatDroppedFolderPaths,
} from './features/folder-path-drop/rules.js';
export { resolveSystemLocale } from './features/i18n/locale.js';
export type { MediaProviderFields, MediaProviderRowsPort } from './features/media-providers/ports.js';
export { DEFAULT_MEDIA_PROVIDER_CATALOG } from './features/media-providers/constants.js';
export { createFindQueryScheduler, FIND_QUERY_SETTLE_MS, type FindQueryClock } from './features/find/find-query-scheduler.js';
export * from './features/live-views/live-views.js';
export { navAvailability } from './features/nav-availability/nav-availability.js';
