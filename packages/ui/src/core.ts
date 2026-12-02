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
