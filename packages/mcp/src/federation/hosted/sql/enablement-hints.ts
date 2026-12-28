import type { ExternalMcpServerKey, ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import { toBool, type StorageKernel } from "@jini-ai/core/contracts/storage";
import { canonicalJson } from "@jini-ai/core/records";
import type { Kysely } from "kysely";
import type { RemoteToolAnnotations } from "../../ports.js";
import { REMOTE_TOOL_NAME_PATTERN } from "../../remote-tool-name.js";
import { capabilityToolHints } from "../../enablement-hints.js";
import { externalMcpAdmissionRevision, readExternalMcpToolGrants } from "../access.js";

type Kernel = Pick<StorageKernel<Kysely<unknown>, unknown>, "run">;

const ENABLEMENT_HINTS = "external_mcp_tool_enablement_hints";

interface EnablementHintRow {
  workspace_id: string;
  server_id: string;
  remote_name: string;
  hints_json: string;
}

export type ReadReviewedExternalMcpTools = (input: ExternalMcpServerKey & {
  /** Only a probe for this target and credential configuration may supply the baseline. */
  admissionRevision: string;
  /** Version of the roster row used for the review. Null indicates a new connection. */
  expectedVersion: number | null;
}) => Promise<readonly {
  remoteName: string;
  declaredAnnotations?: RemoteToolAnnotations | undefined;
}[] | undefined>;

/** Add to the host's content database migration sequence after the roster table exists. */
export async function migrateExternalMcpToolEnablementHints(
  { kernel, serverTable }: { kernel: Kernel; serverTable: string },
): Promise<void> {
  await kernel.run(db => db.schema.createTable(ENABLEMENT_HINTS)
    .addColumn("workspace_id", "text", column => column.notNull())
    .addColumn("server_id", "text", column => column.notNull())
    .addColumn("remote_name", "text", column => column.notNull())
    .addColumn("hints_json", "text", column => column.notNull())
    .addPrimaryKeyConstraint("external_mcp_enablement_hints_pk", ["workspace_id", "server_id", "remote_name"])
    .addForeignKeyConstraint("external_mcp_enablement_hints_server_fk", ["workspace_id", "server_id"],
      serverTable, ["workspace_id", "server_id"], constraint => constraint.onDelete("cascade"))
    .execute());
}

export async function readExternalMcpToolEnablementHints({ kernel, key }: {
  kernel: Kernel; key: ExternalMcpServerKey & { remoteName: string };
}): Promise<{ declaredAnnotations: RemoteToolAnnotations } | null> {
  const row = await kernel.run(db => db.withTables<Record<typeof ENABLEMENT_HINTS, EnablementHintRow>>()
    .selectFrom(ENABLEMENT_HINTS).select("hints_json")
    .where("workspace_id", "=", key.workspaceId).where("server_id", "=", key.serverId)
    .where("remote_name", "=", key.remoteName).executeTakeFirst());
  // An empty hint object is evidence of a reviewed tool that declared no hints.
  return row ? { declaredAnnotations: JSON.parse(row.hints_json) as RemoteToolAnnotations } : null;
}

type ReviewedTools = NonNullable<Awaited<ReturnType<ReadReviewedExternalMcpTools>>>;

export async function getReviewedEnablementHints({ readReviewedTools, record, expectedVersion }: {
  readReviewedTools: ReadReviewedExternalMcpTools | undefined;
  record: ExternalMcpServerRecord;
  expectedVersion: number | null;
}): Promise<ReviewedTools | undefined> {
  // Only enabled saves can introduce tool grants. Resolve evidence before taking the SQL writer lock.
  if (!readReviewedTools || !record.enabled) return undefined;
  return readReviewedTools({
    workspaceId: record.workspaceId, serverId: record.serverId,
    admissionRevision: externalMcpAdmissionRevision(record), expectedVersion,
  });
}

type PreviousGrants = {
  enabled: boolean | number;
  allowed_tool_names: string | null;
  write_allowed_tool_names: string | null;
} | null;

function allowedBefore(previous: PreviousGrants): ReadonlySet<string> {
  // A disabled connection enables its selected tools when it is turned back on.
  if (!previous || !toBool({ value: previous.enabled })) return new Set();
  return new Set(readExternalMcpToolGrants({
    allowedToolNames: previous.allowed_tool_names, writeAllowedToolNames: previous.write_allowed_tool_names,
  }).allowedToolNames);
}

function matches(grants: ReadonlySet<string>, name: string): boolean {
  return grants.has("*") || grants.has(name);
}

function newlyEnabledRows(record: ExternalMcpServerRecord, reviewed: ReviewedTools, previous: PreviousGrants): EnablementHintRow[] {
  const old = allowedBefore(previous);
  const next = new Set(readExternalMcpToolGrants(record).allowedToolNames);
  const reviewedByName = new Map<string, ReviewedTools[number] | null>();
  for (const tool of reviewed) {
    const name = tool.remoteName;
    // A duplicate advertisement cannot establish an unambiguous baseline.
    reviewedByName.set(name, reviewedByName.has(name) ? null : tool);
  }
  const rows: EnablementHintRow[] = [];
  for (const [name, tool] of reviewedByName) {
    // Keep the original baseline on unrelated edits, including write-grant edits.
    if (!tool || !REMOTE_TOOL_NAME_PATTERN.test(name) || matches(old, name) || !matches(next, name)) continue;
    rows.push({ workspace_id: record.workspaceId, server_id: record.serverId, remote_name: name,
      hints_json: canonicalJson({ value: capabilityToolHints(tool.declaredAnnotations) }) });
  }
  return rows;
}

/** Called within the same SQL transaction as the successful Settings save. */
export async function writeEnablementHints({ kernel, record, reviewed, previous }: {
  kernel: Kernel; record: ExternalMcpServerRecord; reviewed: ReviewedTools | undefined; previous: PreviousGrants;
}): Promise<void> {
  // Preserve any previous baseline when the host has no matching reviewed probe.
  if (!reviewed) return;
  const rows = newlyEnabledRows(record, reviewed, previous);
  // Four bindings per row must fit older SQLite builds' 999-variable limit.
  const batchSize = 200;
  for (let start = 0; start < rows.length; start += batchSize) {
    await kernel.run(db => db.withTables<Record<typeof ENABLEMENT_HINTS, EnablementHintRow>>()
      .insertInto(ENABLEMENT_HINTS).values(rows.slice(start, start + batchSize))
      .onConflict(conflict => conflict.columns(["workspace_id", "server_id", "remote_name"])
        .doUpdateSet(({ ref }) => ({ hints_json: ref("excluded.hints_json") }))).execute());
  }
}
