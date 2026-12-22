import type { TransferNaming } from "./transfer-naming.js";

/** Copy-only display defaults; actual persisted schema/marker names remain required host inputs. */
export interface DbTransferMessages {
  plan(required: { naming: Pick<TransferNaming, "defaultSchema" | "schemaPrefix"> }): string;
  readonly setDestination: string;
  readonly status: string;
  readonly run: string;
  readonly planIdDescription: string;
}

/** Host-replaceable runtime prose only. Persisted names, codes and SQL bytes are separate required inputs. */
export interface DbMessages extends DbTransferMessages {
  readonly restorePointUnavailable: string;
  readonly restorePointCostAck: string;
  readonly databaseHealth: string;
  readonly databaseSchemaState: string;
  readonly databasePendingMigrations: string;
  readonly databaseRestorePoints: string;
  readonly databasePlanMigrate: string;
  readonly databaseExecuteMigrate: string;
  readonly databaseCreateRestorePoint: string;
  readonly databaseRestoreGuidance: string;
  privateAreasTaken(required: { where: string }): string;
  readonly noDestination: string;
  readonly uncheckedLinks: string;
  destinationSaved(required: { database: string; host: string }): string;
  missingSourceTable(required: { table: string }): string;
  missingSourceColumn(required: { table: string; column: string }): string;
}

/** Neutral model-facing copy, replaceable as a whole by the host. No UI navigation assumptions. */
export const defaultDbMessages: DbMessages = {
  planIdDescription: "The planId database_transfer_plan returned. Single-use; valid for 10 minutes.",
  plan: ({ naming }) => `Plans a COPY of the source's data into a Postgres database while the source keeps running on its built-in storage. The usual schema names are '${naming.defaultSchema}' for the first source copied there, '${naming.schemaPrefix}<source name>' for any other. The plan uses the schema already marked as belonging to the source or finds an available name, adding a suffix when needed.
Use when: The user asks to copy, move, or transfer their data to Postgres, or before calling database_transfer_run so you can report what will be copied and obtain a planId.
Don't use when: No destination is saved yet or the user wants to change the Postgres address (use database_transfer_set_destination instead), you only want to check where copies go or how the last copy went (use database_transfer_status instead), or you already have a valid planId ready to execute (use database_transfer_run instead).
Arguments: Takes no arguments (empty object {}). Uses the destination saved via database_transfer_set_destination.
Returns: { planned: true, planId, expiresAt, destination: { host, port, database, user }, area, snapshotAt, tableCount, rowCount, replaces, leftOut, notes, nextStep } (planId is single-use and valid for 10 minutes; pass it to database_transfer_run), or { planned: false, code, message, nextStep? }.
Side effects: None on durable state; read-only (captures and unlinks a temporary snapshot, inspects the Postgres target, and stores an in-memory 10-minute plan). Logins, saved keys, secret settings, and files/photos are never copied.
Fails when: ToolInputError for unexpected arguments, ForbiddenError without database-transfer.run permission, or DestinationUnreadableError if the sealed destination cannot be opened. The tool returns { planned: false, code, message } with code NO_DESTINATION, UNREACHABLE, SERVER_TOO_OLD, TARGET_NOT_OURS, NO_CREATE_PERMISSION, UNAVAILABLE, DATABASE_SNAPSHOT_FAILED, or SCHEMA_MISMATCH.
Keywords: plan database copy, transfer to postgres, preview migration. Example requests: "plan copying my data to Postgres", "show me what would be copied to my database"`,
  setDestination: `Opens a human-gated private form where the user pastes a Postgres database address, verifies connectivity and permissions, and saves it as this source's single copy destination.
Use when: No Postgres destination is saved yet (such as after database_transfer_plan returns NO_DESTINATION) or the user wants to set or replace the destination database address.
Don't use when: A destination is already saved and you want to plan a copy (use database_transfer_plan instead), inspect status (use database_transfer_status instead), or execute a planned copy (use database_transfer_run instead). You must never ask for it in chat. If the user shares it there, do not repeat it. Open this tool and suggest changing that database password.
Arguments: Takes no arguments (empty object {}). The connection string is collected only via the private form and is never passed as input or returned.
Returns: { saved: true, destination: { host, port, database, user }, replaces } (replaces is the earlier copy timestamp or null), { saved: false, code, message }, or { saved: false, reason } ("cancelled", "expired", or "abandoned"). Next call database_transfer_plan.
Side effects: Displays a private interactive form and waits; on valid submission, persists the destination connection string in durable storage (replacing any previous destination for this source). Does not copy data.
Fails when: ForbiddenError without database-transfer.run permission or ToolInputError for unexpected arguments or a missing interactive form channel. The tool returns { saved: false, code, message } with INVALID_CONNECTION_STRING, UNREACHABLE, SERVER_TOO_OLD, TARGET_NOT_OURS, or NO_CREATE_PERMISSION, or { saved: false, reason } ("cancelled", "expired", "abandoned").
Keywords: set postgres destination, database connection string, configure transfer target. Example requests: "connect my Postgres database for copies", "change where my database copy goes"`,
  status: `Reports the saved Postgres copy destination (host, port, database, user only), the last recorded copy outcome for that destination, and the copy marker currently stored on that destination.
Use when: The user asks whether their data is copied, where copies go, or when and how the last database copy finished.
Don't use when: You want to set or change the destination (use database_transfer_set_destination instead), preview a new copy and obtain a planId (use database_transfer_plan instead), or run a copy (use database_transfer_run instead).
Arguments: Takes no arguments (empty object {}).
Returns: { destination: { host, port, database, user } | null, lastRun: { copied: true, snapshotAt, tableCount, rowCount } | { copied: false, snapshotAt, code, message } | null, copyOnDestination: { site, snapshotAt } | null | { unreachable: string } }.
Side effects: None; read-only (connects to the saved destination only to read its marker when configured). Never exposes the connection string.
Fails when: ToolInputError for unexpected arguments, ForbiddenError without database-transfer.run permission, or DestinationUnreadableError if the sealed destination cannot be opened. If the destination cannot be reached, returns { unreachable: message } in copyOnDestination instead of throwing.
Keywords: database transfer status, last postgres copy, backup target status. Example requests: "is my data copied to Postgres?", "when was the last database copy?"`,
  run: `Writes the snapshot prepared by database_transfer_plan into this source's private Postgres schema in a single transaction and verifies every table's row count.
Use when: You have a valid planId from database_transfer_plan, have explained to the user what will be copied, and are ready to execute the copy.
Don't use when: You do not have a valid planId yet (use database_transfer_plan first), need to set or change the destination (use database_transfer_set_destination instead), or only want to inspect status (use database_transfer_status instead).
Arguments: planId (required single-use string returned by database_transfer_plan; valid for 10 minutes and bound to the calling principal and workspace).
Returns: { copied: true, destination, area, snapshotAt, tableCount, rowCount, tables: [{ name, rows }], unvalidatedConstraints?, note? }, { copied: false, cancelled: true } on decline, { copied: false, cancelled: false, reason } if confirmation expired or was abandoned, or { copied: false, cancelled: false, code, message }.
Side effects: Writes the planned snapshot in one Postgres transaction into this source's private schema and records the run outcome; a first copy runs immediately, while replacing an earlier copy permanently deletes it, so it first shows a human Copy/Cancel confirmation card and replaces only this source's schema (failures roll back and keep any earlier copy).
Fails when: planId is missing or invalid (ToolInputError), the caller lacks database-transfer.run permission (ForbiddenError), a replacement copy has no interactive confirmation channel (ToolInputError when emitSurface is absent), or returns { copied: false, cancelled: false, code, message } with code PLAN_NOT_FOUND, PLAN_EXPIRED, TARGET_NOT_OURS, COPY_FAILED, or COUNT_MISMATCH.
Keywords: run database copy, execute postgres transfer, push copy. Example requests: "go ahead and copy my database to Postgres", "run the planned database transfer"`,
  restorePointUnavailable: "no restore-point mechanism is available for the source; migration is refused with no attestation override",
  restorePointCostAck: "Explicit cost acknowledgment. Required (must be true) only when the source's restore-point cost class is 'expensive'; ignored when 'cheap'. The call is refused with no override at all when cost class is 'unavailable' (no attestation override).",
  databaseHealth: `Check whether the database is responding.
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
  databaseRestoreGuidance: "Returns a deep-link routing envelope pointing at a host-provided restore destination for restoring the source to an earlier snapshot. Never itself a restore lever.",
  privateAreasTaken: ({ where }) => `every private area the source could use in ${where} already holds other data. Nothing will be overwritten.`,
  noDestination: "no destination database is saved for the source yet",
  uncheckedLinks: "Some copied rows point at records that no longer exist in the source's data. Those links are kept but marked unchecked on the destination; everything was still copied.",
  destinationSaved: ({ database, host }) => `Copies of the source's data will go to ${database} on ${host}.`,
  missingSourceTable: ({ table }) => `the source's database has no '${table}' table`,
  missingSourceColumn: ({ table, column }) => `the source's database has no '${table}.${column}' column`,
};

