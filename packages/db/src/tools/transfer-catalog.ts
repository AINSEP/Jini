import type { AgentToolDefinition } from "@jini-ai/core";
import type { TransferNaming } from "../transfer/types.js";
const SET_DESTINATION_TOOL_ID = "database_transfer_set_destination";
const DATABASE_TRANSFER_RUN_TOOL_ID = "database_transfer_run";
export const DOMAIN = "database-transfer";
export const PLAN_TOOL_ID = "database_transfer_plan";
export const STATUS_TOOL_ID = "database_transfer_status";
const NO_INPUT_SCHEMA = { type: "object", additionalProperties: false, properties: {} } as const;
/** Owner-only: in no built-in role but the owner's `*`. */
export const RUN_PERMISSION = "database-transfer.run";
export const SNAPSHOT_SCOPE_ID = "database-transfer";
/** Postgres 14, the oldest this copy is tested against. */
export const MIN_SERVER_VERSION_NUM = 140000;

import { defaultDbMessages, type DbTransferMessages } from "../core/messages.js";

/**
 * Builds fresh catalog metadata using host naming and replaceable model-facing messages.
 * Naming defaults describe a generic source; they never choose a persisted schema or marker.
 * @returns Four tool definitions with unchanged IDs, permissions, schemas and risk classifications.
 * @complexity O(1) entries and space, plus O(n) description text for n naming/message characters.
 * @example getDatabaseTransferAgentToolCatalog({}, { naming, messages: defaultDbMessages })
 */
export function getDatabaseTransferAgentToolCatalog(
  _required: Record<string, never>,
  { naming = { defaultSchema: "app", schemaPrefix: "app_" }, messages = defaultDbMessages }: {
    naming?: Pick<TransferNaming, "defaultSchema" | "schemaPrefix">;
    messages?: DbTransferMessages;
  } = {},
): AgentToolDefinition[] {
  return [
    {
      name: PLAN_TOOL_ID,
      purpose: "Plan a read-only copy of the source's data into the saved Postgres destination and return a planId.",
      description: `Plans a copy of the source's data into the saved Postgres database (into a private Postgres schema for this source) while the source keeps running on its built-in SQLite storage.
Use when: The user asks to copy, move, or transfer their data to Postgres, or before calling database_transfer_run so you can report what will be copied and obtain a planId.
Don't use when: No destination is saved yet or the user wants to change the Postgres address (use database_transfer_set_destination instead), you only want to check where copies go or how the last copy went (use database_transfer_status instead), or you already have a valid planId ready to execute (use database_transfer_run instead).
Arguments: Takes no arguments (empty object {}). Uses the destination saved via database_transfer_set_destination.
Returns: { planned: true, planId, expiresAt, destination: { host, port, database, user }, area, snapshotAt, tableCount, rowCount, replaces, leftOut, notes, nextStep } (planId is single-use and valid for 10 minutes; pass it to database_transfer_run), or { planned: false, code, message, nextStep? }.
Side effects: None on durable state; read-only (captures and unlinks a temporary snapshot, inspects the Postgres target, and stores an in-memory 10-minute plan). Logins, saved keys, secret settings, and files/photos are never copied.
Fails when: The caller lacks database-transfer.run permission, or returns { planned: false, code, message } with code NO_DESTINATION, UNREACHABLE, SERVER_TOO_OLD, TARGET_NOT_OURS, NO_CREATE_PERMISSION, UNAVAILABLE, DATABASE_SNAPSHOT_FAILED, or SCHEMA_MISMATCH.
Keywords: plan database copy, transfer to postgres, preview migration. Example requests: "plan copying my data to Postgres", "show me what would be copied to my database"`,
      sideEffects: "none",
      authorization: { permission: RUN_PERMISSION },
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      name: SET_DESTINATION_TOOL_ID,
      purpose: "Show a private form for the user to enter, test, and save a Postgres destination database.",
      description: `Opens a human-gated private form where the user pastes a Postgres database address, verifies connectivity and permissions, and saves it as this source's single copy destination.
Use when: No Postgres destination is saved yet (such as after database_transfer_plan returns NO_DESTINATION) or the user wants to set or replace the destination database address.
Don't use when: A destination is already saved and you want to plan a copy (use database_transfer_plan instead), inspect status (use database_transfer_status instead), or execute a planned copy (use database_transfer_run instead). Never ask the user to paste a connection string into chat.
Arguments: Takes no arguments (empty object {}). The connection string is collected only via the private form and is never passed as input or returned.
Returns: { saved: true, destination: { host, port, database, user }, replaces } (replaces is the earlier copy timestamp or null), { saved: false, code, message }, or { saved: false, reason } ("cancelled", "expired", or "abandoned"). Next call database_transfer_plan.
Side effects: Displays a private interactive form and waits; on valid submission, persists the destination connection string in durable storage (replacing any previous destination for this source). Does not copy data.
Fails when: The caller lacks database-transfer.run permission, no interactive form channel exists (ToolInputError when emitSurface is absent), or returns { saved: false, code, message } with INVALID_CONNECTION_STRING, UNREACHABLE, SERVER_TOO_OLD, TARGET_NOT_OURS, or NO_CREATE_PERMISSION, or { saved: false, reason } ("cancelled", "expired", "abandoned").
Keywords: set postgres destination, database connection string, configure transfer target. Example requests: "connect my Postgres database for copies", "change where my database copy goes"`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: RUN_PERMISSION },
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      name: STATUS_TOOL_ID,
      purpose: "Report the saved Postgres copy destination, last copy run outcome, and remote copy marker.",
      description: `Reports the saved Postgres copy destination (host, port, database, user only), the last copy run since server start, and the copy marker currently stored on that destination.
Use when: The user asks whether their data is copied, where copies go, or when and how the last database copy finished.
Don't use when: You want to set or change the destination (use database_transfer_set_destination instead), preview a new copy and obtain a planId (use database_transfer_plan instead), or run a copy (use database_transfer_run instead).
Arguments: Takes no arguments (empty object {}).
Returns: { destination: { host, port, database, user } | null, lastRun: { copied: true, snapshotAt, tableCount, rowCount } | { copied: false, snapshotAt, code, message } | null, copyOnDestination: { site, snapshotAt } | null | { unreachable: string } }.
Side effects: None; read-only (connects to the saved destination only to read its marker when configured). Never exposes the connection string.
Fails when: The caller lacks database-transfer.run permission; if the destination cannot be reached, returns { unreachable: message } in copyOnDestination instead of throwing.
Keywords: database transfer status, last postgres copy, backup target status. Example requests: "is my data copied to Postgres?", "when was the last database copy?"`,
      sideEffects: "none",
      authorization: { permission: RUN_PERMISSION },
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      name: DATABASE_TRANSFER_RUN_TOOL_ID,
      purpose: "Execute a planned copy snapshot into the saved Postgres destination schema.",
      inputExample: { planId: "backup-transfer-plan-4" },
      description: `Writes the snapshot prepared by database_transfer_plan into this source's private Postgres schema in a single transaction and verifies every table's row count.
Use when: You have a valid planId from database_transfer_plan, have explained to the user what will be copied, and are ready to execute the copy.
Don't use when: You do not have a valid planId yet (use database_transfer_plan first), need to set or change the destination (use database_transfer_set_destination instead), or only want to inspect status (use database_transfer_status instead).
Arguments: planId (required single-use string returned by database_transfer_plan; valid for 10 minutes and bound to the calling principal and workspace).
Returns: { copied: true, destination, area, snapshotAt, tableCount, rowCount, tables: [{ name, rows }], unvalidatedConstraints?, note? }, { copied: false, cancelled: true } on decline, { copied: false, cancelled: false, reason } if confirmation expired or was abandoned, or { copied: false, cancelled: false, code, message }.
Side effects: Writes the planned snapshot in one Postgres transaction into this source's private schema and records the run outcome; a first copy runs immediately, while replacing an earlier copy shows a human Copy/Cancel confirmation card and replaces only this source's schema (failures roll back and keep any earlier copy).
Fails when: planId is missing or invalid (ToolInputError), the caller lacks database-transfer.run permission, a replacement copy has no interactive confirmation channel (ToolInputError when emitSurface is absent), or returns { copied: false, cancelled: false, code, message } with code PLAN_NOT_FOUND, PLAN_EXPIRED, TARGET_NOT_OURS, COPY_FAILED, or COUNT_MISMATCH.
Keywords: run database copy, execute postgres transfer, push copy. Example requests: "go ahead and copy my database to Postgres", "run the planned database transfer"`,
      sideEffects: "mutates-durable-state",
      authorization: { permission: RUN_PERMISSION },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["planId"],
        properties: { planId: { type: "string", description: messages.planIdDescription } },
      },
    },
  ];
}

/** Default display catalog; registrations render the actual host naming instead. */
export const databaseTransferAgentToolCatalog = getDatabaseTransferAgentToolCatalog({});
