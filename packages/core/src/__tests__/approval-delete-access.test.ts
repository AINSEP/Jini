import { describe, expect, test } from "vitest";
import { classifyToolCallApproval } from "../tool-call-approval.js";
import { DEFAULT_APPROVAL_CARDS } from "../settings/approval-cards.js";

type Call = Parameters<typeof classifyToolCallApproval>[0];

const SWITCHES = [
  { deletion: true, access: true },
  { deletion: true, access: false },
  { deletion: false, access: true },
  { deletion: false, access: false },
];
const classify = (call: Call, switches: { deletion: boolean; access: boolean }) =>
  classifyToolCallApproval({ ...call, settings: { ...DEFAULT_APPROVAL_CARDS, ...switches } });
const none = { confirmation: "none", reason: null };
const hinted = { destructiveHint: true };

/** A delete that also changes access: either switch covers it. */
function expectDeleteAndAccess(call: Call, whenAccessOn = "confirm-destructive"): void {
  for (const switches of SWITCHES) {
    const expected = switches.access ? { confirmation: whenAccessOn, reason: "access" }
      : switches.deletion ? { confirmation: "confirm-destructive", reason: "deletion" } : none;
    const { confirmation, reason } = classify(call, switches);
    expect({ switches, confirmation, reason }).toEqual({ switches, ...expected });
  }
}

/** An access change that deletes nothing follows only the access switch. */
function expectAccessOnly(call: Call): void {
  for (const switches of SWITCHES) {
    const expected = switches.access ? { confirmation: "confirm", reason: "access" } : none;
    const { confirmation, reason } = classify(call, switches);
    expect({ switches, confirmation, reason }).toEqual({ switches, ...expected });
  }
}

const REMOVALS = ["remove_account", "revoke_api_key", "remove_credentials", "remove_bank_account",
  "remove_password", "remove_api_key"];
const DETACHMENTS = ["unlink_account", "disconnect_account"];

describe("the delete card does not depend on the access switch", () => {
  test.each([...REMOVALS, ...DETACHMENTS])("%s with a destructive hint", toolName => {
    expectDeleteAndAccess({ toolName, args: {}, annotations: hinted });
  });

  test.each(REMOVALS)("%s is a removal by name without a hint", toolName => {
    expectDeleteAndAccess({ toolName, args: {} });
    expectDeleteAndAccess({ toolName, args: {}, annotations: { destructiveHint: false } });
  });

  test.each(["delete_account", "delete_api_key", "delete_credentials"])("%s follows the delete switch", toolName => {
    for (const switches of SWITCHES) {
      expect(classify({ toolName, args: {} }, switches)).toMatchObject(switches.deletion
        ? { confirmation: "confirm-destructive", reason: "deletion" } : none);
    }
  });

  test.each([...DETACHMENTS, "grant_access"])("%s without a destructive hint only changes access", toolName => {
    expectAccessOnly({ toolName, args: {} });
    expectAccessOnly({ toolName, args: {}, annotations: { destructiveHint: false } });
  });

  test.each(REMOVALS)("%s through a generic executor with a destructive hint", action => {
    expectDeleteAndAccess({ toolName: "execute_tool", args: { action }, annotations: hinted });
  });

  // Here the executor's own hint is the delete, and the action it names only changes access.
  test.each(DETACHMENTS)("%s through a generic executor with a destructive hint", action => {
    for (const switches of SWITCHES) {
      const expected = switches.deletion ? { confirmation: "confirm-destructive", reason: "deletion" }
        : switches.access ? { confirmation: "confirm", reason: "access" } : none;
      const { confirmation, reason } = classify({ toolName: "execute_tool", args: { action }, annotations: hinted }, switches);
      expect({ switches, confirmation, reason }).toEqual({ switches, ...expected });
    }
  });

  test.each(REMOVALS)("%s named by a generic executor without a hint", action => {
    const call = { toolName: "execute_tool", args: { action } };
    expectDeleteAndAccess(call);
    expect(classify(call, { deletion: true, access: false }).actions).toEqual([action]);
    expect(classify(call, { deletion: false, access: false }).actions).toEqual([]);
  });

  test.each(DETACHMENTS)("%s named by a generic executor without a hint only changes access", action => {
    expectAccessOnly({ toolName: "execute_tool", args: { action } });
  });

  // These instruction and permission names ask for a plain card while the access switch is on.
  test.each(["delete_agent_permissions", "remove_assistant_access", "delete_assistant_instructions",
    "purge_agent_policy"])("%s keeps its access card and still asks as a delete", toolName => {
    expectDeleteAndAccess({ toolName, args: {} }, "confirm");
    expectDeleteAndAccess({ toolName: "execute_tool", args: { action: toolName } }, "confirm");
  });

  test.each(["update_system_prompt", "set_agent_privacy"])("%s with a destructive hint", toolName => {
    expectDeleteAndAccess({ toolName, args: {}, annotations: hinted }, "confirm");
  });

  test.each(["update_system_prompt", "set_agent_privacy"])("%s without a hint only changes access", toolName => {
    expectAccessOnly({ toolName, args: {} });
  });

  test.each(["Remove account", "Revoke API key"])("a browser target of %s", hint => {
    expectDeleteAndAccess({ toolName: "computer", args: {}, browser: { actionHints: [hint] } });
  });

  test("an action named in a plain tool's arguments is a delete under the delete switch", () => {
    for (const switches of SWITCHES) {
      const risk = classify({ toolName: "table_operation", args: { action: "remove_account" }, effect: "write" }, switches);
      expect(risk.reason).toBe(switches.deletion ? "deletion" : null);
    }
  });

  test.each([
    { toolName: "execute_tool", args: { tool_id: "remove_account" } },
    { toolName: "execute_tool", args: { input: JSON.stringify({ action: "remove_account" }) } },
    { toolName: "table_operation", args: { action: "delete_agent_policy" } },
  ])("an indirect deletion follows only the delete switch: %j", call => {
    for (const switches of SWITCHES) {
      expect(classify(call, switches)).toMatchObject(switches.deletion
        ? { confirmation: "confirm-destructive", reason: "deletion" } : none);
    }
  });

  test.each([
    { toolName: "execute_tool", args: { tool_id: "grant_access" } },
    { toolName: "execute_tool", args: { input: JSON.stringify({ action: "disconnect_account" }) } },
    { toolName: "table_operation", args: { action: "set_agent_privacy" } },
  ])("an indirect access-only change does not gain a delete card: %j", call => {
    for (const switches of SWITCHES) expect(classify(call, switches)).toMatchObject(none);
  });
});
