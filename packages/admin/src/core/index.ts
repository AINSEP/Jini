/**
 * @file `@jini-ai/admin/core` — the universal half. No React, no DOM.
 *
 * This is the layer a panel author codes against. Anything that touches `window` lives in
 * `@jini-ai/admin/browser`; anything that imports React lives in `@jini-ai/admin/react`. The
 * boundary is enforced by this package's vitest config, which deliberately runs `src/core/**`
 * without a DOM environment so a leak fails loudly rather than passing quietly.
 */

// Manifest — what a panel is, and what mounts.
export type { AdminNavEntry, AdminPanel, AdminRoutePattern } from './manifest/types.js';
export {
  buildAgentPageMap,
  buildAgentScreens,
  buildNav,
  panelHref,
  resolveAgentPageId,
  resolvePanels,
} from './manifest/rules.js';
export type { AdminNavGroup, AdminNavItem, AdminRegistryContext } from './manifest/rules.js';

// Routing — pure, registry-driven.
export type { AdminRoute } from './routing/types.js';
export {
  DEFAULT_ADMIN_BASE,
  adminHref,
  currentRoutePath,
  matchRoute,
  stripTrailingSlash,
} from './routing/rules.js';
export { createAdminAgentRouteTable } from './routing/agent-route-table.js';
export type { AdminAgentRouteEffects, CreateAdminAgentRouteTableRequired } from './routing/agent-route-table.js';

// Transport — the seam every route group is built on.
export { createAdminClient, createHttpTransport } from './transport/index.js';
export type {
  AdminClient,
  AdminRouteGroupFactory,
  AdminTransport,
  AdminFetch,
  HttpTransportOptions,
} from './transport/index.js';

// Gated destructive operations.
export type { GatedConfirmResult, GatedOperation, GatedPlanResult } from './gated/types.js';

// Data table sort state — plain data shared with `@jini-ai/admin/react`'s `DataTable`, so a host
// can hold this shape without importing the React layer just for the type.
export type { DataTableSortDirection, DataTableSortState } from './data-table/types.js';

// Ports. See `./ports/README.md` for the one port deliberately absent (`execution`).
export type {
  AdminAnalyticsHit,
  AdminAnalyticsPort,
  AdminAuthPort,
  AdminAuthUser,
  AdminComment,
  AdminCommentsPort,
  AdminCommentsQueuePage,
  AdminDatabasePort,
  AdminDegradedBanner,
  AdminDisclosureResult,
  AdminExtensionEnabledResult,
  AdminExtensionsPort,
  AdminIdentityPort,
  AdminIdentityUser,
  AdminIntegrationDelivery,
  AdminIntegrationDeliverySummary,
  AdminIntegrationSubscription,
  AdminIntegrationsPort,
  AdminLedgerRow,
  AdminMedia,
  AdminMediaPort,
  AdminMember,
  AdminMembersPort,
  AdminPlugin,
  AdminPolicy,
  AdminRecoveryDeepLinkResult,
  AdminRecoveryPort,
  AdminRecoveryStatus,
  AdminRestorePoint,
  AdminRestorePointSummary,
  AdminSchemaDriftStatus,
  AdminSchemaSnapshot,
  AdminSchemaState,
  AdminRole,
  AdminSettingsPort,
  AdminWorkspace,
  AdminWorkspacePort,
  CategoryCount,
  CommentModerationAction,
  CommentsSettings,
  CommentStatus,
  DatabaseContextEnvelope,
  DegradedBannerActionKind,
  DegradedBannerKind,
  MigrateForwardResult,
  RestoreConfirmInput,
  RestoreExecuteInput,
  RestoreExecuteResult,
  RestorePointCostClass,
  SettingResolvedValue,
  SettingResetResponse,
  SettingScope,
  SettingValueResponse,
} from './ports/index.js';
export type {
  AdminAssignMenuLocationResult,
  AdminDeleteMenuResult,
  AdminFormCreateInput,
  AdminFormDefinition,
  AdminFormField,
  AdminFormNotifyConfig,
  AdminFormsPort,
  AdminFormSubmission,
  AdminFormSubmissionPage,
  AdminFormUpdatePatch,
  AdminMenu,
  AdminMenuBinding,
  AdminMenuCreateInput,
  AdminMenuCustomTarget,
  AdminMenuEntryTarget,
  AdminMenuItem,
  AdminMenuItemAttrs,
  AdminMenuRouteTarget,
  AdminMenusPort,
  AdminMenuTarget,
  AdminMenuTermTarget,
  AdminMenuUpdateTreeInput,
  AdminMenuUrlTarget,
  AdminRedirect,
  AdminRedirectCreateInput,
  AdminRedirectHitStats,
  AdminRedirectImportFailure,
  AdminRedirectImportResult,
  AdminRedirectListFilter,
  AdminRedirectsPort,
  AdminRedirectUpdatePatch,
  AdminSeoAnalysis,
  AdminSeoEntryChoice,
  AdminSeoIssue,
  AdminSeoMeta,
  AdminSeoOpenGraph,
  AdminSeoOverrides,
  AdminSeoOverridesPatch,
  AdminSeoPort,
  AdminSeoRobotsDirective,
  AdminSeoRobotsRule,
  AdminSeoSettings,
  AdminSeoSettingsPatch,
  AdminSeoTwitterCard,
  FormDefinitionStatus,
  FormFieldType,
  MenuStatus,
  NavTargetKind,
  RedirectMatchType,
  RedirectSource,
  RedirectStatus,
  RedirectStatusCode,
  SeoIssueSeverity,
  SeoOpenGraphType,
  SeoTwitterCardKind,
} from './ports/index.js';

// Generic entity port — the one port that carries its own schema, so a single screen can render an
// application's own entities with no per-entity code. Types here; runtime in `./entities/rules.js`.
export type {
  AdminEntityDescriptor,
  AdminEntityField,
  AdminEntityFieldKind,
  AdminEntityFilter,
  AdminEntityJsonField,
  AdminEntityListQuery,
  AdminEntityPage,
  AdminEntityPort,
  AdminEntityRegistry,
  AdminEntityRelationField,
  AdminEntityRow,
  AdminEntityRowData,
  AdminEntityScalarField,
  AdminErasedEntityPort,
} from './ports/index.js';
export {
  createAdminEntityRegistry,
  describeAdminEntityFieldMismatch,
  eraseEntityPort,
  getErasedEntityPort,
  listErasedEntityPorts,
} from './entities/rules.js';
export type { AdminEntityErasureOptions, AdminEntityRowViolation } from './entities/rules.js';

export type { AdminShellContext, AdminShellNavigationPort, AdminShellSession, AdminShellSessionPort } from './ports/shell.js';

export { loadNamespaceValues, saveChangedEntries, readString, readBoolean, readNumber } from './ledger-slice.js';
export type { LedgerEntry, LedgerCandidate } from './ledger-slice.js';

export type { AdminExportRunSnapshot, AdminExportRunStatus } from './ports/index.js';
