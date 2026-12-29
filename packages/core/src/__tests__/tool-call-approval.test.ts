import { expect, test } from "vitest";
import { classifyToolCallApproval } from "../tool-call-approval.js";
import { DEFAULT_APPROVAL_CARDS, type ApprovalCardCategory } from "../settings/approval-cards.js";

const calls = {
  deletion: { toolName: "delete_post", args: {} },
  spending: { toolName: "place_order", args: {} },
  outbound: { toolName: "publish_post", args: {} },
  access: { toolName: "grant_permission", args: {} },
  toolChanges: { toolName: "update_post", args: {}, effect: "write" },
  browserActions: { toolName: "computer", args: { action: "click" }, browser: {} },
} as const;

test.each(Object.keys(calls) as ApprovalCardCategory[])("%s independently controls cards in both states", category => {
  const call = calls[category];
  expect(classifyToolCallApproval({ ...call, settings: { ...DEFAULT_APPROVAL_CARDS, [category]: true } })).toMatchObject({
    reason: category, confirmation: category === "deletion" ? "confirm-destructive" : "confirm",
  });
  expect(classifyToolCallApproval({ ...call, settings: { ...DEFAULT_APPROVAL_CARDS, [category]: false } })).toMatchObject({
    reason: null, confirmation: "none",
  });
  expect(classifyToolCallApproval(call).reason).toBe(DEFAULT_APPROVAL_CARDS[category] ? category : null);
});

test("sending funds is monetary even when the outbound switch is off", () => {
  const call = { toolName: "computer", args: {}, browser: { actionHints: ["Send money"] } };
  expect(classifyToolCallApproval({ ...call, settings: { ...DEFAULT_APPROVAL_CARDS, outbound: false } }).reason).toBe("spending");
  expect(classifyToolCallApproval({ ...call, settings: { ...DEFAULT_APPROVAL_CARDS, spending: false } }).reason).toBeNull();
});

test("one disabled category does not waive another in the same call", () => {
  const risk = classifyToolCallApproval({
    toolName: "execute_tool", args: { actions: [{ action: "delete_record" }, { action: "send_email" }] },
    settings: { ...DEFAULT_APPROVAL_CARDS, deletion: false },
  });
  expect(risk).toEqual({ confirmation: "confirm", reason: "outbound", actions: ["send_email"], spends: false, unreadable: false });
});

test("unknown effects only keep previously required cards", () => {
  expect(classifyToolCallApproval({ toolName: "opaque", args: {} })).toMatchObject({ confirmation: "none", reason: null });
  expect(classifyToolCallApproval({ toolName: "opaque", args: {}, priorUnknownApproval: "all" })).toMatchObject({ confirmation: "confirm", reason: "unknown" });
  expect(classifyToolCallApproval({ toolName: "update_record", args: {}, effect: "unknown" })).toMatchObject({ confirmation: "confirm", reason: "unknown" });
});

test.each([
  ["Delete item", "deletion"],
  ["Click Pay now", "spending"],
  ["Place an order", "spending"],
  ["Click Send message", "outbound"],
  ["Click Sign in", "access"],
  ["Transfer ownership", "access"],
  ["Open details", null],
])("a browser label or action summary of %s reports %s", (hint, reason) => {
  expect(classifyToolCallApproval({ toolName: "computer", args: {}, browser: { actionHints: [hint] } }).reason).toBe(reason);
});

test.each(["get_transfer_status", "list_posts", "create_post_draft", "update_post", "update_payment_method", "get_login_status", "archive_post", "transfer_file", "checkout_branch"])(
  "%s runs without a card with default settings", toolName => {
    expect(classifyToolCallApproval({ toolName, args: {} }).confirmation).toBe("none");
  });

test("unreadable input alone preserves the existing surface policy", () => {
  let args: Record<string, unknown> = {};
  for (let i = 0; i < 8; i++) args = { next: args };
  const call = { toolName: "execute_tool", args } as const;
  expect(classifyToolCallApproval(call)).toMatchObject({ unreadable: true, confirmation: "none" });
  expect(classifyToolCallApproval({ ...call, priorUnknownApproval: "executor-depth" })).toMatchObject({ unreadable: true, confirmation: "confirm", reason: "unknown" });
  expect(classifyToolCallApproval({ ...call, toolName: "send_email" })).toMatchObject({ unreadable: true, confirmation: "confirm", reason: "outbound" });
});

test("an ordinary write stays a change even when its remote hint says read-only", () => {
  const settings = { ...DEFAULT_APPROVAL_CARDS, toolChanges: true };
  expect(classifyToolCallApproval({ toolName: "create_record", args: {}, annotations: { readOnlyHint: true }, settings }).reason).toBe("toolChanges");
});

test.each([
  ["delete", "deletion", "confirm-destructive"],
  ["delete_record", "deletion", "confirm-destructive"],
  ["purchase", "spending", "confirm"],
  ["place_order", "spending", "confirm"],
])("a read-only hint does not override the %s action argument", (action, reason, confirmation) => {
  expect(classifyToolCallApproval({
    toolName: "manage_records", args: { action }, annotations: { readOnlyHint: true },
  })).toMatchObject({ reason, confirmation });
});

test.each([
  { toolName: "manage_records", args: { action: "get_record" } },
  { toolName: "list_records", args: { action: "delete_record" } },
  { toolName: "query_database", args: { sql: "SELECT * FROM records", action: "delete_record" } },
])("read inputs stay direct for $toolName", call => {
  expect(classifyToolCallApproval({ ...call, annotations: { readOnlyHint: true } }).confirmation).toBe("none");
});

test("deep SQL still detects deletion and read-only SQL stays direct", () => {
  let args: Record<string, unknown> = { sql: "DELETE FROM records" };
  for (let i = 0; i < 8; i++) args = { next: args };
  const settings = { ...DEFAULT_APPROVAL_CARDS, toolChanges: true };
  const call = { toolName: "execute_sql", annotations: { readOnlyHint: false }, settings };
  expect(classifyToolCallApproval({ ...call, args })).toMatchObject({ confirmation: "confirm-destructive", reason: "deletion" });
  expect(classifyToolCallApproval({ ...call, args: { sql: "SELECT * FROM records" } }).confirmation).toBe("none");
  expect(classifyToolCallApproval({ ...call, args: { sql: "SELECT 1; UPDATE records SET visible = true" } }).reason).toBe("toolChanges");
});

test("media generation is treated as paid by name unless the host attests it is free", () => {
  const media = { toolName: "generateImage", args: {} };
  expect(classifyToolCallApproval(media)).toMatchObject({ confirmation: "confirm", reason: "spending" });
  expect(classifyToolCallApproval({ ...media, freeMediaGeneration: true }).confirmation).toBe("none");
  expect(classifyToolCallApproval({ ...media, freeMediaGeneration: true, effect: "spends-money" }).reason).toBe("spending");
  expect(classifyToolCallApproval({ toolName: "generate_report", args: {} }).confirmation).toBe("none");
});

test.each(["delete_comment", "cancel_send_money", "cancel_generate_video"])("%s only uses the deletion switch", toolName => {
  expect(classifyToolCallApproval({ toolName, args: {} }).reason).toBe("deletion");
  expect(classifyToolCallApproval({ toolName, args: {}, settings: { ...DEFAULT_APPROVAL_CARDS, deletion: false } }).confirmation).toBe("none");
});

test("a message lookup by message ID stays direct while addressing a message asks", () => {
  expect(classifyToolCallApproval({ toolName: "message", args: { message_id: "m-1" } }).confirmation).toBe("none");
  expect(classifyToolCallApproval({ toolName: "message", args: { recipient_id: "p-1", text: "Hello" } }).reason).toBe("outbound");
});

test.each([
  "create_image", "create_video", "create_audio", "create_music", "create_speech", "createImage",
  "make_image", "make_video", "make_audio", "generate_speech",
  "create_video_from_image", "create_image_variation", "create_video_generation", "create_video_task",
  "text_to_video", "textToVideo", "text_to_image", "text_to_speech", "text_to_speech_stream",
  "image_to_video", "image_to_video_v2", "vendor_text_to_video", "convert_image_to_video",
  "create_text_to_video", "generate_text_to_speech", "create_sound_effect",
])("%s is paid media generation, like generate_video", toolName => {
  expect(classifyToolCallApproval({ toolName, args: {} })).toMatchObject({ confirmation: "confirm", reason: "spending", spends: true });
  expect(classifyToolCallApproval({ toolName, args: {}, freeMediaGeneration: true })).toMatchObject({ confirmation: "none", spends: false });
});

test.each([
  "list_text_to_video_models", "get_image_to_video_status", "check_text_to_speech", "show_create_video_options",
  "text_to_video_status", "text_to_video_task_status", "image_to_video_list", "text_to_speech_voices",
  "create_video_status", "create_canvas", "create_blank_image", "create_image_canvas", "create_document",
  "create_video_project", "create_music_playlist", "create_audio_folder", "create_image_gallery",
  "create_video_call", "make_folder", "add_image_to_video", "attach_image_to_video", "add_text_to_image",
  "upload_image_to_video_library", "image_to_text", "speech_to_text", "text_to_slug",
])("%s costs nothing and gets no spending card", toolName => {
  expect(classifyToolCallApproval({ toolName, args: {} })).toMatchObject({ confirmation: "none", spends: false });
});

test.each([
  "Move to Bin", "Move to Trash", "Move to the Trash", "Move to Recycle Bin", "Move 3 items to Trash",
  "Move “Report” to Bin", "move-to-trash",
])("a browser target of %s is a deletion, like Delete", hint => {
  const call = { toolName: "computer", args: { action: "click" }, browser: { actionHints: [hint] } };
  expect(classifyToolCallApproval(call)).toMatchObject({ confirmation: "confirm-destructive", reason: "deletion" });
  expect(classifyToolCallApproval({ ...call, settings: { ...DEFAULT_APPROVAL_CARDS, deletion: false } }).confirmation).toBe("none");
});

test.each([
  { toolName: "move_to_trash", args: {} },
  { toolName: "moveToBin", args: {} },
  { toolName: "move_post_to_trash", args: {} },
  { toolName: "execute_tool", args: { action: "move_to_trash" } },
])("$toolName $args is a deletion by name as well", call => {
  expect(classifyToolCallApproval(call)).toMatchObject({ confirmation: "confirm-destructive", reason: "deletion" });
});

test.each([
  "Restore from Trash", "Restore from Bin", "Open Trash", "View Bin", "Trash", "Show items moved to Trash",
  "Move from Trash to Inbox", "Undo move to Trash", "Move to folder",
])("a browser target of %s is not a deletion", hint => {
  expect(classifyToolCallApproval({ toolName: "computer", args: { action: "click" }, browser: { actionHints: [hint] } }).confirmation).toBe("none");
});

test.each(["restore_from_trash", "list_trash", "open_trash", "view_bin", "trash_record"])("%s still runs without a card", toolName => {
  expect(classifyToolCallApproval({ toolName, args: {} }).confirmation).toBe("none");
});

test("cancelling a media job is a deletion, not a purchase", () => {
  expect(classifyToolCallApproval({ toolName: "cancel_text_to_video", args: {} })).toMatchObject({ reason: "deletion", spends: false });
});

test.each(["wire_money", "wire_funds", "wireCash", "stripe_wire_money", "get_and_wire_funds"])("%s asks as spending", toolName => {
  expect(classifyToolCallApproval({ toolName, args: {} })).toMatchObject({ confirmation: "confirm", reason: "spending" });
});

test.each(["wire_component", "wire_up_webhook", "get_wire_money_status", "list_wire_funds", "draft_money_wire"])("%s raises no card", toolName => {
  expect(classifyToolCallApproval({ toolName, args: {} })).toMatchObject({ confirmation: "none", reason: null });
});

test.each([
  "approve_comment", "unapprove_comment", "hide_comment", "unhide_comment",
  "spam_comment", "moderate_comment", "resolve_comment", "pin_comment",
  "flag_comment", "reject_comment", "mark_comment_spam", "trash_comment",
  "label_message", "mark_message_read", "star_message", "create_draft_email",
])("%s uses the ordinary-write policy", toolName => {
  const call = { toolName, args: {}, priorUnknownApproval: "all" } as const;
  expect(classifyToolCallApproval(call)).toMatchObject({ confirmation: "none", reason: null });
  expect(classifyToolCallApproval({ ...call, settings: { ...DEFAULT_APPROVAL_CARDS, toolChanges: true } }))
    .toMatchObject({ confirmation: "confirm", reason: "toolChanges" });
});

test.each([
  ["delete_comment", "deletion", "confirm-destructive"],
  ["pay_invoice", "spending", "confirm"],
  ["transfer_money", "spending", "confirm"],
  ["send_email", "outbound", "confirm"],
  ["post_comment", "outbound", "confirm"],
  ["publish_post", "outbound", "confirm"],
  ["schedule_post", "outbound", "confirm"],
  ["grant_access", "access", "confirm"],
  ["opaque", "unknown", "confirm"],
  ["moderate_and_post_comment", "outbound", "confirm"],
])("%s retains its approval card", (toolName, reason, confirmation) => {
  expect(classifyToolCallApproval({ toolName, args: {}, priorUnknownApproval: "all" }))
    .toMatchObject({ confirmation, reason });
});

test.each(["create_post", "publish_post", "publish_page", "publish_draft", "schedule_post"])(
  "%s uses the ordinary-write policy when the host verifies local publication",
  toolName => {
    const call = { toolName, args: {}, priorUnknownApproval: "all" } as const;
    expect(classifyToolCallApproval(call)).toMatchObject({ confirmation: "confirm", reason: "outbound" });
    expect(classifyToolCallApproval({ ...call, localPublication: true }))
      .toMatchObject({ confirmation: "none", reason: null });
    expect(classifyToolCallApproval({ ...call, localPublication: true, args: { action: "send_email" } }))
      .toMatchObject({ confirmation: "confirm", reason: "outbound" });
  },
);

test.each([
  [{ toolName: "generate_video", effect: "spends-money", verifiedFreeCall: "price-quote" }, "spending"],
  [{ toolName: "pay_invoice", verifiedFreeCall: "price-quote" }, "spending"],
  [{ toolName: "cancel_order", verifiedFreeCall: "stop-auto-renewal" }, "deletion"],
  [{ toolName: "cancel_trial_auto_renewal", annotations: { destructiveHint: true }, verifiedFreeCall: "stop-auto-renewal" }, "deletion"],
  [{ toolName: "opaque", effect: "unknown", verifiedFreeCall: "price-quote" }, "unknown"],
] as const)("call evidence does not override a protected or unknown effect (%j)", (call, reason) => {
  expect(classifyToolCallApproval({ ...call, args: {} }).reason).toBe(reason);
});

test("unreadable operation inputs keep their existing protected cards", () => {
  let args: Record<string, unknown> = { action: "send_email" };
  for (let depth = 0; depth < 8; depth++) args = { nested: args };
  for (const call of [
    { toolName: "moderate_comment", args },
    { toolName: "publish_post", args, localPublication: true },
    { toolName: "generate_video", args, verifiedFreeCall: "price-quote" },
    { toolName: "cancel_trial_auto_renewal", args, verifiedFreeCall: "stop-auto-renewal" },
  ] as const) {
    expect(classifyToolCallApproval(call)).toMatchObject({
      unreadable: true,
      reason: expect.stringMatching(/^(outbound|spending|deletion)$/),
    });
  }
});

test("a destructive hint leaves ambiguous comment removal gated", () => {
  expect(classifyToolCallApproval({ toolName: "trash_comment", args: {}, annotations: { destructiveHint: true } }))
    .toMatchObject({ confirmation: "confirm", reason: "outbound" });
});

test("an unresolved action field keeps the card for a moderation tool", () => {
  expect(classifyToolCallApproval({ toolName: "moderate_comment", args: { action: "send email" } }))
    .toMatchObject({ confirmation: "confirm", reason: "outbound" });
});
