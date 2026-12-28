/** Outside tools name their effects in many ways; each of these needs the host's confirmation. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { classifyPersonalToolCall } from "../personal-tool-risk.js";

const risk = (toolName: string, args: Record<string, unknown> = {}) => classifyPersonalToolCall({ toolName, args });

test.each(["empty_trash", "emptyRecycleBin", "rm", "rm_file", "unlink_file"])(
  "%s asks before destroying", name => { assert.equal(risk(name).confirmation, "confirm-destructive"); });

test.each(["create_message_draft", "create_comment_template", "update_comment", "update_member_profile", "list_members",
  "get_visibility", "get_notification_settings", "list_messages", "trash_file", "get_unlink_status"])(
  "%s still runs without a card", name => { assert.equal(risk(name).confirmation, "none"); });

test.each([
  { actionName: "delete_file" }, { action_name: "delete_file" }, { toolId: "delete_file" }, { tool_id: "delete_file" },
  { httpMethod: "DELETE" }, { tool: "run", arguments: JSON.stringify({ action: "delete_file" }) },
])("an executor's input %j names a deletion", args => {
  assert.equal(risk("execute_tool", args).confirmation, "confirm-destructive");
});

test.each([
  { actionName: "create_comment" }, { action_name: "grant_access" }, { toolId: "send_email" }, { tool_id: "update_widget" },
  { tool: "run", arguments: JSON.stringify({ action: "publish_post" }) },
])("a further key or JSON text %j adds no card for posting, access or other changes", args => {
  assert.equal(risk("execute_tool", args).confirmation, "none");
});

test.each([{ actionName: "create_purchase" }, { tool: "run", arguments: JSON.stringify({ action: "pay_invoice" }) }])(
  "an executor's input %j names a payment", args => {
    assert.equal(risk("execute_tool", args).confirmation, "confirm");
    assert.equal(risk("execute_tool", args).spends, true);
  });

test("an executor's unparsable or plain text input is not read as an action", () => {
  assert.equal(risk("execute_tool", { tool: "get_thing", note: "{not json" }).confirmation, "none");
  assert.equal(risk("execute_tool", { httpMethod: "POST" }).confirmation, "none");
});
