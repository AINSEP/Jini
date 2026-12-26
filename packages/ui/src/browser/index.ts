// @jini-ai/ui/browser — small, generic browser-interaction hooks shared across
// feature extractions (popovers/dialogs dismissing on outside-click/Escape,
// global keydown shortcuts scoped to a component's active lifetime). See
// archived UI provenance ledger for the extractions that motivated this and
// AGENTS.md's `packages/ui` entry for how this directory relates to
// `utils/`, `hooks/`, and `components/`.

export * from './useDismissOnOutsideOrEscape.js';
export * from './useGlobalKeydown.js';
export * from './useFileDropTarget.js';
export { mountRenderer, type MountRendererDeps, type MountRendererOptions, type RendererRoot } from './mount-renderer.js';
export { createBrowserIncidentReporterPorts } from './incident-reporter-ports.js';
export { mountRecoveringRenderer } from './mount-recovering-renderer.js';
export { menuFocusIndex, useMenuKeyboard, type DocumentFocus } from './useMenuKeyboard.js';
export { settingsControlHandlers, useDismissibleDropdown, type DismissibleDropdown, type SettingsControlHandlers } from './useDismissibleDropdown.js';
export { createTracedFetch, type CreateTracedFetchOptions, type TracedObservabilityPort } from './traced-fetch.js';
export { formatTraceparent, parseTraceparent, type TraceIdsLike } from './trace-context.js';
export {
  createPageTimings,
  type CreatePageTimingsOptions,
  type LongTask,
  type PageNavigationEntry,
  type PagePerformance,
  type PageTimingClock,
  type PageTimings,
  type PageView,
} from './page-timings.js';
