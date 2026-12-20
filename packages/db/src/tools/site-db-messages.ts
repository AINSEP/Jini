import { defaultDbMessages, type DbMessages } from "../core/messages.js";

/**
 * @file Site wording for the `@jini-ai/db/tools` database tools. The package defaults speak of "the
 * source"; a host that serves one site has its tools say "this site", and their descriptions are the
 * bytes the host's descriptor snapshot pins from the pre-extraction catalog. The transfer tools' copy
 * lives in `site-transfer-messages.ts`. Specification references (requirement or decision ids) are
 * not part of this profile: a host that cites its own documents in this copy overrides those fields.
 */
export const SITE_DATABASE_MESSAGES: DbMessages = {
  ...defaultDbMessages,
  restorePointUnavailable: "no restore-point mechanism is available for this site; the in-product migrate is refused with no attestation override",
  restorePointCostAck: "Explicit cost acknowledgment. Required (must be true) only when this site's restore-point cost class is 'expensive'; ignored when 'cheap'. The call is refused with no override at all when cost class is 'unavailable' (no attestation override).",
  databaseHealth: `Check whether this site's database is responding.
Use when: You want to check connectivity and whether the migration table can be read.
Don't use when: You need schema snapshots or a list of unapplied changes. Use database_get_schema_state or database_list_pending_migrations.
Arguments: No arguments.
Returns: canOpenDb, migrationsTableReadable, and driftStatus, which can be unknown.
Side effects: Reads database status.
Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.`,
  databaseSchemaState: `Check whether the stored and applied schema identities agree.
Use when: You want to compare the saved schema stamp with the applied migration identity.
Don't use when: You need a connectivity check or a list of unapplied migrations. Use database_get_health or database_list_pending_migrations.
Arguments: No arguments.
Returns: status (in-sync, ahead, behind, diverged, or unknown), siteMeta, and runtime. Each snapshot can be null.
Side effects: Reads schema identities.
Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.`,
  databasePendingMigrations: `List bundled database migrations that have yet to be applied.
Use when: You want to see which migration entries are outstanding.
Don't use when: You need to check for an interrupted operation. Use recovery_get_status.
Arguments: No arguments.
Returns: items with the index and tag of each pending migration.
Side effects: Reads the migration journal and applied migration records.
Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.`,
  databaseRestorePoints: `List the recorded database restore points.
Use when: You need a checkpoint ID or want to see when checkpoints were captured.
Don't use when: You want to see migration and restore events. Use database_query_timeline. To create a checkpoint, use backup_create_restore_point.
Arguments: No arguments.
Returns: items with id, trigger, costClass, kind, watermarkAtCapture, createdAt, and artifactRef, newest first.
Side effects: Reads restore-point records.
Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.`,
  databasePlanMigrate: `Preview the forward-migration plan and its restore-point cost class.
Use when: You want to see whether the site can take a restore point for the migration workflow.
Don't use when: You want a list of unapplied changes or to start the approval flow. Use database_list_pending_migrations or database_execute_migrate_forward.
Arguments: No arguments.
Returns: domain, planId, planHash, and details with costClass and siteId.
Side effects: Computes a plan and may record issuance for approval. The database migration workflow does not run.
Fails when: ToolInputError for unexpected arguments. The gateway throws ForbiddenError when authorization fails, including OWNER_REQUIRED if a configured approval store cannot issue a plan without an owner.`,
  databaseExecuteMigrate: `Run the confirmed database forward-migration workflow.
Use when: The user asks to proceed after seeing the restore-point cost class from database_plan_migrate_forward.
Don't use when: You only want a preview or a standalone backup. Use database_plan_migrate_forward or backup_create_restore_point.
Arguments: No arguments. A person must confirm in chat.
Returns: migrated: true on success, or the confirmation outcome if the person does not approve in time.
Side effects: After confirmation, captures a restore point and records the migration in the ledger. The built-in migration hook leaves schema application to startup.
Fails when: ToolInputError with DATABASE_RESTORE_POINT_UNAVAILABLE if backup is unavailable. ForbiddenError if authorization fails, PlanStaleError for a stale plan, TokenExpiredError or TokenAlreadyRedeemedError for an unusable token, and MigrationAlreadyInFlightError when a migration or restore holds the operation lock.`,
  databaseCreateRestorePoint: `Capture a manual database restore point.
Use when: The user wants a fresh checkpoint outside the migration workflow.
Don't use when: You want to find a checkpoint or check how captures work. Use database_list_restore_points or backup_get_capabilities.
Arguments: Optional costAck. Set it to true after the user acknowledges the cost when the cost class is expensive.
Returns: restorePoint with id, costClass, and kind.
Side effects: Captures a backup artifact and saves a restore-point record with trigger manual.
Fails when: ToolInputError for malformed arguments, ForbiddenError without backup.create, ValidationError for unacknowledged expensive captures, or RestorePointUnavailableError if no capture mechanism is available.`,
  databaseRestoreGuidance: "Returns a deep-link routing envelope pointing at the Recovery surface for restoring this site to an earlier snapshot. Never itself a restore lever.",
};
