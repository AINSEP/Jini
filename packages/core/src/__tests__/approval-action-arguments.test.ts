import { describe, expect, test } from "vitest";
import { classifyToolCallApproval } from "../tool-call-approval.js";
import { DEFAULT_APPROVAL_CARDS } from "../settings/approval-cards.js";

const table = (args: unknown) => classifyToolCallApproval({ toolName: "table_operation", args, effect: "write" });

describe("a delete or payment named only in the arguments", () => {
  test.each([
    { operation: "delete" }, { action: "remove_rows" }, { op: "drop" }, { command: "purge" },
    { method: "DELETE" }, { operations: [{ op: "insert" }, { op: "delete" }] }, { actions: ["delete"] },
    { action: "delete_user_role" },
  ])("%j shows the delete card", args => {
    expect(table(args)).toMatchObject({ confirmation: "confirm-destructive", reason: "deletion" });
  });

  test.each([{ action: "purchase" }, { operation: "refund" }, { op: "generate_image" }])("%j shows the spending card", args => {
    expect(table(args)).toMatchObject({ confirmation: "confirm", reason: "spending", spends: true });
  });

  test.each([
    { operation: "insert" }, { operation: "update" }, { action: "send_email" }, { action: "grant_access" },
    { action: "publish" }, { action: "sync_quantum" }, { method: "POST" }, { method: "remove" },
    { name: "delete" }, { title: "delete" }, { operation: "delete the old rows" },
  ])("%j stays card-free", args => {
    expect(table(args)).toMatchObject({ confirmation: "none", reason: null, spends: false });
  });

  test("a file called delete is not a delete", () => {
    expect(classifyToolCallApproval({ toolName: "create_file", args: { name: "delete" } }).confirmation).toBe("none");
  });

  test.each([
    { toolName: "audit_log", effect: "read" as const },
    { toolName: "audit_log", annotations: { readOnlyHint: true } },
    { toolName: "update_audit_log", annotations: { readOnlyHint: true } },
    { toolName: "search_events" },
  ])("a read filtering on a delete stays card-free: %j", call => {
    expect(classifyToolCallApproval({ ...call, args: { action: "delete" } }).confirmation).toBe("none");
  });

  test("table operations honor the asserted action and a host-verified read", () => {
    const call = { toolName: "table_operation", args: { operation: "delete" }, annotations: { readOnlyHint: true } };
    expect(classifyToolCallApproval(call)).toMatchObject({ confirmation: "confirm-destructive", reason: "deletion" });
    expect(classifyToolCallApproval({ ...call, effect: "read" }).confirmation).toBe("none");
  });

  test("an audit event filter leaves an independently named operation classifiable", () => {
    expect(classifyToolCallApproval({
      toolName: "audit_log", annotations: { readOnlyHint: true }, args: { action: "delete", operation: "place_order" },
    })).toMatchObject({ confirmation: "confirm", reason: "spending" });
  });

  test("switching the delete card off keeps the opt-in card for other changes", () => {
    const settings = { ...DEFAULT_APPROVAL_CARDS, deletion: false, toolChanges: true };
    expect(classifyToolCallApproval({ toolName: "table_operation", args: { operation: "delete" }, effect: "write", settings }))
      .toMatchObject({ confirmation: "confirm", reason: "toolChanges" });
  });

  test("an argument nested past the depth cap is not inspected and adds nothing", () => {
    let args: unknown = { operation: "delete" };
    for (let level = 0; level < 8; level += 1) args = { child: args };
    expect(table(args).confirmation).toBe("none");
  });
});

describe("an argument value that deletes nothing", () => {
  const none = { confirmation: "none", reason: null, spends: false };
  const deletion = { confirmation: "confirm-destructive", reason: "deletion" };

  test.each([
    { operation: "cancel", id: "row-1" }, { action: "Cancel" }, { actions: ["cancel"] },
    { operations: [{ op: "insert" }, { op: "cancel" }] },
  ])("a bare cancel stays card-free: %j", args => {
    expect(table(args)).toMatchObject(none);
  });

  test.each([
    "remove_permission", "remove_permissions", "revoke_permission", "revoke_permissions", "remove_access",
    "revoke_access", "removePermission", "RevokeAccess", "remove-permissions", "revoke.permission",
    "remove:access", "REVOKE_PERMISSIONS",
  ])("taking access away stays card-free: %s", operation => {
    expect(table({ operation })).toMatchObject(none);
  });

  test.each([
    "delete", "purge", "destroy", "remove", "erase", "wipe", "truncate", "cancel_booking",
    "remove_account", "remove_role", "remove_user",
  ])("%s keeps the delete card", operation => {
    expect(table({ operation })).toMatchObject(deletion);
  });

  test.each([
    { actions: ["cancel", "delete"] }, { operations: [{ op: "revoke_access" }, { op: "delete" }] },
    { method: "DELETE" }, { operation: "cancel", method: "DELETE" },
  ])("a delete beside them keeps the delete card: %j", args => {
    expect(table(args)).toMatchObject(deletion);
  });

  test.each(["cancel_booking", "remove_permission", "revoke_access"])("a tool named %s keeps its card", toolName => {
    expect(classifyToolCallApproval({ toolName, args: {} }).confirmation).toBe("confirm-destructive");
  });

  test.each(["cancel", "remove_permission", "revoke_access"])("a generic executor naming %s keeps its card", action => {
    expect(classifyToolCallApproval({ toolName: "execute_tool", args: { action } }))
      .toMatchObject({ confirmation: "confirm-destructive", actions: [action] });
  });

  test.each([{ annotations: { destructiveHint: true } }, { effect: "destructive" as const }])(
    "a declared destructive cancel keeps the delete card: %j", declared => {
      expect(classifyToolCallApproval({ toolName: "table_operation", args: { operation: "cancel" }, ...declared }))
        .toMatchObject(deletion);
    });
});

describe("generate_media", () => {
  test.each(["generate_media", "generateMedia", "generate_media_batch"])("%s shows the spending card", toolName => {
    expect(classifyToolCallApproval({ toolName, args: {} })).toMatchObject({ confirmation: "confirm", reason: "spending" });
  });

  test("stays card-free when the host verified the generation is free", () => {
    expect(classifyToolCallApproval({ toolName: "generate_media", args: {}, freeMediaGeneration: true }).confirmation).toBe("none");
  });

  test.each(["create_media", "make_media", "generate_media_sitemap", "generate_media_report", "media_list_assets", "list_generate_media"])(
    "%s does not become a paid call", toolName => {
      expect(classifyToolCallApproval({ toolName, args: {} }).spends).toBe(false);
    });
});
