/**
 * @file Public surface (barrel) for the `content-types` library.
 *
 * A module's public contract is its `index.ts` — deep imports from outside this
 * directory should go through here.
 *
 * See `../entries/index.js`'s header for why these two ship as separate subpaths rather than one.
 */
export type {
  ContentTypeFieldKind,
  IndexableFieldKind,
  ContentTypeFieldDef,
  ContentTypeStatus,
  ContentTypeRecord,
  ActorPrincipalKind,
  ActorIdentityInput,
} from "./types.js";
/** Declaration kinds include storage-only values; queryability uses the narrower indexable set. */
export {
  CONTENT_TYPE_FIELD_KINDS,
  CONTENT_TYPE_SCALAR_KINDS,
  INDEXABLE_FIELD_KINDS,
  STORAGE_ONLY_FIELD_KINDS,
  isContentTypeFieldKind,
  isIndexableFieldKind,
} from "./types.js";

export type { ContentTypeListPort } from "./list.js";

export { parseContentTypeFieldDefs } from "./field-defs.js";

/**
 * These are exported as **values**, not types: callers catch them with `instanceof`. Because this
 * barrel re-exports rather than redeclares, there is exactly one class object per error across
 * every consumer. `ForbiddenError`/`VersionConflictError`/`ContentTypeNotFoundError` are this
 * module's own and are deliberately distinct from the same-named classes on `../entries/index.js`
 * and `../core/commands/command.js` — a consumer must catch the one it actually called into.
 */
export {
  ForbiddenError,
  InvalidKeyGrammarError,
  ReservedContentTypeKeyError,
  InvalidFieldNameGrammarError,
  InvalidFieldKindError,
  /**
   * A SUBCLASS of `InvalidFieldKindError` — an existing boundary whose `instanceof` list already
   * carries the parent maps this to the same `400 VALIDATION_ERROR` with no change. Catch it by
   * name only if the finer distinction matters.
   */
  StorageOnlyFieldNotQueryableError,
  InvalidFieldShapeError,
  QueryableFieldCapExceededError,
  VersionConflictError,
  ContentTypeNotFoundError,
  ContentTypeAlreadyExistsError,
  ValidationError,
  ContentTypeLifecycleError,
} from "./errors.js";
export { contentTypeWriteErrorStatus } from "./write-error-status.js";

/** Identifier grammar and live index-transition contracts used by schema writes. */
export type { FieldIndexState, FieldIndexTransition } from "./index-provisioning.js";
export {
  IDENTIFIER_GRAMMAR_PATTERN,
  validateIdentifierGrammar,
  resolveFieldIndexTransition,
} from "./index-provisioning.js";

export type {
  AuthorizeFn,
  ContentTypeRevisionInput,
  ContentTypeRepoPort,
  IndexProvisionerPort,
  OutboxPort,
  WatermarkPort,
  ContentTypeWriteServiceDeps,
  RegisterContentTypeRequired,
  UpdateContentTypeFieldsRequired,
} from "./write-service.js";
export { registerContentType, updateContentTypeFields } from "./write-service.js";

export type {
  LifecycleTransitionInput,
  DeprecateContentTypeRequired,
  ReactivateContentTypeRequired,
  TeardownIndexProvisionerPort,
  TombstoneContentTypeRequired,
} from "./lifecycle.js";
export {
  deprecateContentType,
  reactivateContentType,
  tombstoneContentType,
} from "./lifecycle.js";

export type {
  ContentTypeLifecycleOp,
  ContentTypeLifecycleHandler,
  LifecycleDispatchDeps,
} from "./lifecycle-dispatch.js";
export {
  CONTENT_TYPE_LIFECYCLE_OP_NAMES,
  CONTENT_TYPE_LIFECYCLE_OPS,
  parseContentTypeLifecycleOp,
} from "./lifecycle-dispatch.js";

/**
 * The in-memory repository and the no-op index provisioner. The latter is the correct
 * `IndexProvisionerPort` for any store with no DDL to run (an in-memory or document backend), not
 * merely a test double.
 */
export {
  InMemoryContentTypeRepo,
  NoopContentTypeIndexProvisioner,
  toContentTypeOutbox,
} from "./repo.memory.js";

/** The agent-tool surface for this domain (see `agent-tools.ts` for what is deliberately omitted). */
export {
  contentTypesAgentToolCatalog,
} from "./agent-tools.js";

/**
 * The agent-tool wiring for this domain.
 *
 * `ContentTypesToolDeps` is declared structurally rather than derived from any host's
 * request-scoped dependency bag, which is what lets a host satisfy it by passing whatever object it
 * already has — the shape is the contract, so no host type needs to be named here.
 */
export {
  buildContentTypesRegistrations,
  contentTypesDerivedRisk,
  type ContentTypesToolDeps,
} from "./tool-registrations.js";

/**
 * There is no SQLite adapter export here, deliberately — same reason as `../entries/index.js`.
 */

export type {
  CleanupEligibilityCheckRepoPort,
  PlanCleanupGatewayPort,
  PlanCleanupRequired,
  ExecuteCleanupGatewayPort,
  CleanupRemovalRepoPort,
  ExecuteCleanupRequired,
} from "./cleanup.js";
