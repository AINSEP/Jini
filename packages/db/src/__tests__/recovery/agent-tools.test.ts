import { describe, expect, it } from "vitest";
import { createRecoveryAgentToolCatalog } from "../../recovery/agent-tools.js";

/**
 * @file REQ-23/24/25 (SPEC-019) — Recovery's agent-tool catalog contract (C-307; INV-06).
 *
 * Covers: AC-33 (backup_plan_restore + backup_execute_restore present, no confirm tool),
 * AC-34 (backup_create_restore_point present, unwrapped), AC-35 (read-only tools succeed with no
 * durable state change — asserted here at the catalog-contract level: sideEffects: 'none').
 */
const GUIDANCE = "For repository backups, call repo_capabilities then repo_backup_push. Exports live under Settings → Export.";
const SOURCE = "records_read.restore_point";
const EXPECTED = [
  ["backup_list_restore_points", "backup.read", "none"],
  ["backup_get_capabilities", "backup.read", "none"],
  ["backup_plan_restore", "backup.read", "none"],
  ["backup_execute_restore", "backup.restore", "mutates-durable-state"],
  ["backup_create_restore_point", "backup.create", "mutates-durable-state"],
  ["recovery_get_status", "backup.read", "none"],
  ["recovery_resolve_deep_link", "backup.read", "none"],
];

describe("createRecoveryAgentToolCatalog", () => {
  const catalog = createRecoveryAgentToolCatalog({ backupWorkflowGuidance: GUIDANCE, restorePointIdSource: SOURCE });

  it("keeps ids, permissions, side effects and order fixed by the engine", () => {
    expect(catalog.map((t) => [t.name, t.authorization.permission, t.sideEffects])).toEqual(EXPECTED);
    expect(catalog.some((t) => t.name === "backup_confirm_restore")).toBe(false);
    expect(catalog.find((t) => t.name === "backup_execute_restore")?.actorClassRule).toBe("confirmer-must-equal-own-delegatedBy");
  });

  it("names the host-injected backup workflow in backup_get_capabilities", () => {
    expect(catalog.find((t) => t.name === "backup_get_capabilities")?.description).toBe(
      `Check which restore-point mechanism is available for this site.
Use when: You want to find out whether restore-point captures are available and whether they require cost acknowledgment. ${GUIDANCE}
Don't use when: You want to find existing backups or investigate a recovery warning. Use backup_list_restore_points or recovery_get_status.
Arguments: No arguments.
Returns: costClass and kind, plus any host-provided capability guidance.
Side effects: Reads backup capabilities.
Fails when: ToolInputError for unexpected arguments and ForbiddenError without backup.read.`,
    );
  });

  it("names the host-injected restore point source in both restore schemas", () => {
    for (const name of ["backup_plan_restore", "backup_execute_restore"]) {
      expect(catalog.find((t) => t.name === name)?.inputSchema).toEqual({
        type: "object", additionalProperties: false, required: ["restorePointId"],
        properties: { restorePointId: { type: "string", minLength: 1, description: `A restore point id, as returned by ${SOURCE}.` } },
      });
    }
  });

  it("only the execute tool may mention confirmation", () => {
    expect(catalog.filter((t) => /confirm/i.test(t.description)).map((t) => t.name)).toEqual(["backup_execute_restore"]);
  });
});

it("AC-33/INV-06: execute explains human confirmation and the lack of an undo snapshot", () => {
  const catalog = createRecoveryAgentToolCatalog({ backupWorkflowGuidance: GUIDANCE, restorePointIdSource: SOURCE });
  expect(catalog.find(tool => tool.name === "backup_execute_restore")?.description).toBe(
    `Restore the site to a checkpoint after human confirmation.
Use when: The user asks to restore a specific backup after reviewing backup_plan_restore.
Don't use when: You only want to see what a restore would discard. Use backup_plan_restore.
Arguments: Pass restorePointId from backup_list_restore_points. The person confirms in chat.
Returns: restored: true with restoreRunId, state, and restartRequired on success, or the confirmation outcome when the restore does not run.
Side effects: Replaces the site's current database state with the chosen backup after confirmation. The restore workflow takes no new checkpoint first. This can't be undone.
Fails when: ToolInputError for malformed input or ForbiddenError without backup.restore. Restore errors include COST_CLASS_UNAVAILABLE, RESTORE_POINT_NOT_FOUND, NOT_AUTHORIZED, PLAN_STALE, TOKEN_EXPIRED, TOKEN_ALREADY_REDEEMED, RESTORE_CONFIRM_MALFORMED, and RESTORE_OPERATION_IN_FLIGHT.`,
  );
  expect(catalog.some(tool => tool.name === "backup_confirm_restore")).toBe(false);
});
