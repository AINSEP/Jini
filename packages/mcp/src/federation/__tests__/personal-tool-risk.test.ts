import assert from "node:assert/strict";
import { test } from "vitest";
import { classifyPersonalToolCall } from "../personal-tool-risk.js";

const risk = (toolName: string, args: Record<string, unknown> = {}) => classifyPersonalToolCall({ toolName, args });

test.each(["get_post", "list_posts", "search_purchases", "get_transfer_status", "slack_get_post", "getOrder", "update_order", "create_issue", "opaque"])(
  "%s runs without a card", name => { assert.equal(risk(name).confirmation, "none"); });

test.each(["create_post", "publish_post", "place_order", "send_email", "gmail_send_message", "delete_file", "get_and_send", "purchase", "cancel_order"])(
  "%s asks", name => { assert.notEqual(risk(name).confirmation, "none"); });

test("only money moving counts as spending", () => {
  assert.equal(risk("place_order").spends, true);
  assert.equal(risk("createPayment").spends, true);
  assert.equal(risk("send_email").spends, false);
});

test("hints add a card and never remove one", () => {
  assert.equal(classifyPersonalToolCall({ toolName: "publish_post", args: {}, annotations: { readOnlyHint: true } }).confirmation, "confirm");
  assert.equal(classifyPersonalToolCall({ toolName: "opaque", args: {}, annotations: { destructiveHint: true } }).confirmation, "confirm-destructive");
});

test("a generic executor is judged by the action its input names", () => {
  assert.deepEqual(risk("execute_tool", { calls: [{ tool_slug: "GMAIL_SEND_EMAIL" }, { tool_slug: "GMAIL_FETCH" }] }),
    { confirmation: "confirm", spends: false, actions: ["GMAIL_SEND_EMAIL"], unreadable: false });
  assert.equal(risk("run", { action: "charge_card" }).spends, true);
  assert.equal(risk("execute_tool", { name: "Send this invoice" }).confirmation, "none");
  assert.equal(risk("create_issue", { name: "send_email" }).confirmation, "none");
});

test("an executor's input too deep to read needs the card", () => {
  let args: Record<string, unknown> = { tool: "get_thing" };
  for (let depth = 0; depth < 8; depth++) args = { next: args };
  const risk = classifyPersonalToolCall({ toolName: "execute_tool", args });
  assert.deepEqual([risk.confirmation, risk.unreadable], ["confirm", true]);
});

test("an executor's method or operation names the action, but a bare HTTP POST does not", () => {
  const confirmation = (args: Record<string, unknown>) => classifyPersonalToolCall({ toolName: "execute_request", args }).confirmation;
  assert.equal(confirmation({ method: "messages.send" }), "confirm");
  assert.equal(confirmation({ operation: "send_email" }), "confirm");
  assert.equal(confirmation({ method: "POST" }), "none");
});

test("cancel_order requires destructive confirmation without annotations", () => {
  assert.equal(risk("cancel_order").confirmation, "confirm-destructive");
});
