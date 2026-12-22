import type { DbMessages, DbTransferMessages } from "../core/messages.js";

/**
 * @file Site wording for the `@jini-ai/db/tools` transfer tools. The package defaults speak of "the
 * source"; a host that serves one site has its transfer tools say "this site", and the four
 * descriptions are the bytes the host's descriptor snapshot pins from the pre-extraction catalog.
 * `plan` names the real schemas from the host's `TransferNaming` (its default schema and per-site prefix).
 */
export const SITE_TRANSFER_MESSAGES: DbTransferMessages & Pick<DbMessages, "privateAreasTaken" | "noDestination" | "uncheckedLinks" | "destinationSaved" | "missingSourceTable" | "missingSourceColumn"> = {
  planIdDescription: "The planId database_transfer_plan returned. Single-use; valid for 10 minutes.",
  plan: ({ naming }) => `Plans a COPY of this site's data into a Postgres database while this site keeps running on its built-in storage. The usual schema names are '${naming.defaultSchema}' for the first site copied there, '${naming.schemaPrefix}<site name>' for any other. The plan uses the schema already marked as belonging to this site or finds an available name, adding a suffix when needed.
Use when: The user asks to copy, move, or transfer their data to Postgres, or before calling database_transfer_run so you can report what will be copied and obtain a planId.
Don't use when: No destination is saved yet or the user wants to change the Postgres address (use database_transfer_set_destination instead), you only want to check where copies go or how the last copy went (use database_transfer_status instead), or you already have a valid planId ready to execute (use database_transfer_run instead).
Arguments: Takes no arguments (empty object {}). Uses the destination saved via database_transfer_set_destination.
Returns: { planned: true, planId, expiresAt, destination: { host, port, database, user }, area, snapshotAt, tableCount, rowCount, replaces, leftOut, notes, nextStep } (planId is single-use and valid for 10 minutes; pass it to database_transfer_run), or { planned: false, code, message, nextStep? }.
Side effects: None on durable state; read-only (captures and unlinks a temporary snapshot, inspects the Postgres target, and stores an in-memory 10-minute plan). Logins, saved keys, secret settings, and files/photos are never copied.
Fails when: ToolInputError for unexpected arguments, ForbiddenError without database-transfer.run permission, or DestinationUnreadableError if the sealed destination cannot be opened. The tool returns { planned: false, code, message } with code NO_DESTINATION, UNREACHABLE, SERVER_TOO_OLD, TARGET_NOT_OURS, NO_CREATE_PERMISSION, UNAVAILABLE, DATABASE_SNAPSHOT_FAILED, or SCHEMA_MISMATCH.
Keywords: plan database copy, transfer to postgres, preview migration. Example requests: "plan copying my data to Postgres", "show me what would be copied to my database"`,
  setDestination: `Opens a human-gated private form where the user pastes a Postgres database address, verifies connectivity and permissions, and saves it as this site's single copy destination.
Use when: No Postgres destination is saved yet (such as after database_transfer_plan returns NO_DESTINATION) or the user wants to set or replace the destination database address.
Don't use when: A destination is already saved and you want to plan a copy (use database_transfer_plan instead), inspect status (use database_transfer_status instead), or execute a planned copy (use database_transfer_run instead). You must never ask for it in chat. If the user shares it there, do not repeat it. Open this tool and suggest changing that database password.
Arguments: Takes no arguments (empty object {}). The connection string is collected only via the private form and is never passed as input or returned.
Returns: { saved: true, destination: { host, port, database, user }, replaces } (replaces is the earlier copy timestamp or null), { saved: false, code, message }, or { saved: false, reason } ("cancelled", "expired", or "abandoned"). Next call database_transfer_plan.
Side effects: Displays a private interactive form and waits; on valid submission, persists the destination connection string in durable storage (replacing any previous destination for this site). Does not copy data.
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
  run: `Writes the snapshot prepared by database_transfer_plan into this site's private Postgres schema in a single transaction and verifies every table's row count.
Use when: You have a valid planId from database_transfer_plan, have explained to the user what will be copied, and are ready to execute the copy.
Don't use when: You do not have a valid planId yet (use database_transfer_plan first), need to set or change the destination (use database_transfer_set_destination instead), or only want to inspect status (use database_transfer_status instead).
Arguments: planId (required single-use string returned by database_transfer_plan; valid for 10 minutes and bound to the calling principal and workspace).
Returns: { copied: true, destination, area, snapshotAt, tableCount, rowCount, tables: [{ name, rows }], unvalidatedConstraints?, note? }, { copied: false, cancelled: true } on decline, { copied: false, cancelled: false, reason } if confirmation expired or was abandoned, or { copied: false, cancelled: false, code, message }.
Side effects: Writes the planned snapshot in one Postgres transaction into this site's private schema and records the run outcome; a first copy runs immediately, while replacing an earlier copy permanently deletes it, so it first shows a human Copy/Cancel confirmation card and replaces only this site's schema (failures roll back and keep any earlier copy).
Fails when: planId is missing or invalid (ToolInputError), the caller lacks database-transfer.run permission (ForbiddenError), a replacement copy has no interactive confirmation channel (ToolInputError when emitSurface is absent), or returns { copied: false, cancelled: false, code, message } with code PLAN_NOT_FOUND, PLAN_EXPIRED, TARGET_NOT_OURS, COPY_FAILED, or COUNT_MISMATCH.
Keywords: run database copy, execute postgres transfer, push copy. Example requests: "go ahead and copy my database to Postgres", "run the planned database transfer"`,
  privateAreasTaken: ({ where }) => `every private area this site could use in ${where} already holds other data. Nothing will be overwritten.`,
  noDestination: "no destination database is saved for this site yet",
  uncheckedLinks: "Some copied rows point at records that no longer exist in this site's data. Those links are kept but marked unchecked on the destination; everything was still copied.",
  destinationSaved: ({ database, host }) => `Copies of this site's data will go to ${database} on ${host}.`,
  missingSourceTable: ({ table }) => `this site's database has no '${table}' table`,
  missingSourceColumn: ({ table, column }) => `this site's database has no '${table}.${column}' column`,
};
