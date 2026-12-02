// `@jini-ai/ui/core` — the framework-free half of this package: types, decision rules,
// catalogs, and host port contracts for settings and other UI surfaces. No React, no DOM.
//
// This is the former `@jini-ai/ui-core` package, folded in here (2026-08-01) once it became
// clear it was never a standalone package — it was always the framework-free half of THIS
// package's features, split out only because nothing else made that pairing discoverable. See
// this package's README for the full feature map and the `ui-core`/`ui`/`admin` boundary table.
//
// Every export below is a relative re-export of the exact same file the old `@jini-ai/ui-core`
// package's own `src/index.ts` pointed at (now living under `features/<domain>/` alongside — but
// never importing — that feature's `react/` half). Deliberately NOT `export * from
// './features/<domain>/index.js'`: each feature's own barrel also re-exports its React
// components, which would break the "importable without React" guarantee this subpath exists to
// provide. List the framework-free files by name instead.

// Framework-free rules and contracts used by hosts. Feature entries own the wider APIs.
export { ACCENT_SWATCH_PRESETS } from './features/appearance/constants.js';
export {
  groupPresets,
  isProviderConfigured,
  nextConfigForPresetSelect,
  resolveSelectedPreset,
} from './features/execution/rules.js';
export type { FolderPathDropPort } from './features/folder-path-drop/ports.js';
export { folderPathsFromDataTransfer } from './features/folder-path-drop/rules.js';
export { resolveSystemLocale } from './features/i18n/locale.js';
export type { MediaProviderFields, MediaProviderRowsPort } from './features/media-providers/ports.js';
export { createFindQueryScheduler, FIND_QUERY_SETTLE_MS, type FindQueryClock } from './features/find/find-query-scheduler.js';
export * from './features/live-views/live-views.js';
export { navAvailability } from './features/nav-availability/nav-availability.js';
export { resolveRovingIndex } from './utils/roving-index.js';

export type {
  AboutUpdateControl,
  AboutUpdatePrimaryAction,
  AboutUpdateTone,
  AppVersionInfo,
  SilentUpdatesState,
  UpdateKind,
  UpdaterDownloadProgress,
  UpdaterEnvironment,
  UpdaterModel,
  UpdaterState,
  UpdaterStatus,
} from './features/about/types.js';

export {
  ABOUT_UPDATE_KEYS,
  beginSilentUpdatesWrite,
  deriveAboutUpdateControl,
  isAboutUpdateActionDisabled,
  resolveSilentUpdatesWriteFailure,
  resolveSilentUpdatesWriteSuccess,
} from './features/about/rules.js';

export type { SettingsThemeChoice } from './features/appearance/types.js';

export * from './features/connectors/constants.js';

export * from './features/connectors/ports.js';

export type {
  ProjectLocation,
  ProjectLocationDraft,
  ProjectLocationsActionResult,
  StoredProjectLocation,
} from './features/project-locations/types.js';

export {
  DEFAULT_LOCATION_ID,
  externalLocations,
  isDuplicatePath,
  locationLabel,
  resolveDefaultLocationId,
  saveableDrafts,
  toStoredLocations,
} from './features/project-locations/rules.js';

export type { ProjectLocationsPort } from './features/project-locations/ports.js';

export { createFakeProjectLocationsPort } from './features/project-locations/dependencies.js';

export type {
  SkillDetail,
  SkillDraft,
  SkillDraftError,
  SkillFileEntry,
  SkillFilterOption,
  SkillFilters,
  SkillSource,
  SkillSummary,
  SourceFilter,
} from './features/skills/types.js';

export {
  EMPTY_SKILL_DRAFT,
  filterSkills,
  formatSkillFileSize,
  hasAnyCategory,
  humanizeSkillCategory,
  isBuiltInSkill,
  isDeletableSkill,
  localizedSkillDescription,
  localizedSkillName,
  parseTriggers,
  skillFileLeafName,
  skillFileTreeIndent,
  skillFilterOptions,
  skillMatchesFilters,
  skillMatchesSearch,
  summaryToDraft,
  validateSkillDraft,
} from './features/skills/rules.js';

export type { SkillWritePayload, SkillsPort } from './features/skills/ports.js';

export { createFakeSkillsPort } from './features/skills/dependencies.js';

export type { TabbedDialogChromeLabels, TabbedDialogTabMeta } from './features/tabbed-dialog/types.js';
export type {
  TabbedDialogChromeLabels as SettingsDialogChromeLabels,
  TabbedDialogTabMeta as SettingsDialogTabMeta,
} from './features/tabbed-dialog/types.js';
export { findActiveTab, resolveInitialActiveTabId } from './features/tabbed-dialog/rules.js';

// --- privacy ---
export type { PrivacyConsentState, TelemetryPreferences } from './features/privacy/types.js';
export {
  generateInstallationId,
  hasMadeConsentDecision,
  isSharingEnabled,
  nextStateForDeclineAll,
  nextStateForDeleteMyData,
  nextStateForShareAll,
  nextStateForTelemetryPatch,
} from './features/privacy/rules.js';


// --- source-config-list ---
// Full surface of the source-config-list domain logic. `export *`, matching the old ui-core
// source-config-list barrel: the React side imports these modules directly, so an omission here
// silently becomes a broken import there.
export * from './features/source-config-list/agent-handles.js';
export * from './features/source-config-list/constants.js';
export * from './features/source-config-list/dependencies.js';
export * from './features/source-config-list/ports.js';
export * from './features/source-config-list/rules.js';
export * from './features/source-config-list/types.js';
