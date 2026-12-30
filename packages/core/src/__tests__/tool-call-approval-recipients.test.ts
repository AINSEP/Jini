import { expect, test } from "vitest";
import { classifyToolCallApproval } from "../tool-call-approval.js";

const ask = (toolName: string, extra: Partial<Parameters<typeof classifyToolCallApproval>[0]> = {}) =>
  classifyToolCallApproval({ toolName, args: {}, ...extra });

test.each([
  "moderate_comment", "approve_comment", "comments_approve_comment", "comments_mark_comment_spam", "comments_trash_comment",
  "comments_hide_comment", "label_message", "modify_email_labels", "gmail_add_label_to_message", "mark_message_read",
  "mark_email_as_read", "mark_message_unread", "star_message", "unstar_email", "message_star", "email_archive",
  "create_draft_email", "draft_email", "create_reply_draft", "draft_reply",
  "publish_page", "pages_publish", "publish_entry", "collections_entry_publish", "content_post_publish", "admin.publish_content",
  "content_post_get", "content_post_list", "content_post_search", "content_post_create", "content_post_update",
  "database_plan_migrate_forward", "database_execute_migrate_forward", "chat.send_message",
])("%s reaches no other person, so it shows no card", toolName => {
  expect(ask(toolName)).toMatchObject({ confirmation: "none", reason: null });
});

test.each([
  "send_email", "send_draft", "send_draft_email", "send_reply_draft", "reply_to_comment", "post_message", "forward_email",
  "message_user", "email_unread_summary", "approve_and_reply_comment", "label_and_email", "comment_on_issue", "chat_send_message",
  "publish_post", "create_post", "post_tweet", "publish_to_twitter", "publish_social_post", "publish_content_to_slack",
  "publish_newsletter", "newsletter_send_campaign", "content_post_to_social", "deployment_execute_static_publish",
])("%s still asks before it reaches other people", toolName => {
  expect(ask(toolName)).toMatchObject({ confirmation: "confirm", reason: "outbound" });
});

test.each(["cancel_auto_renew", "cancel_trial_auto_renewal", "cancelAutoRenewal", "cancel_subscription_renewal", "cancel_renewal"])(
  "%s turns a renewal off, which deletes nothing", toolName => {
    expect(ask(toolName)).toMatchObject({ confirmation: "none", reason: null });
  });

test.each(["cancel_order", "cancel_subscription", "delete_renewal_record", "cancel_renewal_and_delete_account", "trial_delete"])(
  "%s still asks for a delete card", toolName => {
    expect(ask(toolName)).toMatchObject({ reason: "deletion" });
  });

test("a call the host marks as known free asks no spend card, and only that call", () => {
  const priceCheck = { toolName: "generate_video", args: { cost_only: true }, effect: "spends-money" as const };
  expect(classifyToolCallApproval({ ...priceCheck, knownFree: true })).toMatchObject({ confirmation: "none", spends: false });
  expect(classifyToolCallApproval(priceCheck)).toMatchObject({ reason: "spending", spends: true });
  const nested = { toolName: "execute_tool", args: { tool: "generate_video" } };
  expect(classifyToolCallApproval({ ...nested, knownFree: true })).toMatchObject({ confirmation: "none", actions: [] });
  expect(ask("delete_video", { knownFree: true })).toMatchObject({ reason: "deletion" });
  expect(ask("send_video", { knownFree: true })).toMatchObject({ reason: "outbound" });
});

test.each([
  "post_draft_reply", "post_reply_draft", "post_draft_comment", "post_comment_draft", "post_draft_message",
  "post_forward_draft", "social_content_post", "linkedin_content_post", "create_social_content_post",
  "content_post_twitter", "publish_page_posts",
])("%s posts to other people, so it asks", toolName => {
  expect(ask(toolName)).toMatchObject({ confirmation: "confirm", reason: "outbound" });
});

test.each(["admin.content_post_get", "content_post_get_by_id", "publish_content_post", "publish_content_posts"])(
  "%s stays on the site's own content", toolName => {
    expect(ask(toolName)).toMatchObject({ confirmation: "none", reason: null });
  });

test("a connected server's chat.send_message asks, unlike the chat pane's own", () => {
  expect(ask("chat.send_message", { connectedTool: true })).toMatchObject({ confirmation: "confirm", reason: "outbound" });
});

test.each(["cancel_renewal_reminder", "cancel_auto_renewal_notice"])("%s removes something, so it asks as a delete", toolName => {
  expect(ask(toolName)).toMatchObject({ reason: "deletion" });
});

test.each(["cancel_auto_renew", "cancel_subscription_renewal", "cancel_auto_renewal_for_domain"])(
  "%s only turns a renewal off", toolName => {
    expect(ask(toolName)).toMatchObject({ reason: null });
  });

test.each([
  "approve_email", "unapprove_email", "reject_email", "resolve_email", "moderate_email",
  "approve_message", "unapprove_message", "reject_message", "resolve_message", "moderate_message",
  "approve_dm", "unapprove_dm", "reject_dm", "resolve_dm", "moderate_dm",
  "email_approve", "message_reject", "approve_the_message", "gmail_approve_email",
  "approve_draft_email", "reject_draft_message",
])("%s can release or answer a held message, so it asks", toolName => {
  expect(ask(toolName)).toMatchObject({ confirmation: "confirm", reason: "outbound" });
});

test("an executor that names a held message approval asks too", () => {
  expect(ask("execute_tool", { args: { tool: "approve_email" } })).toMatchObject({ reason: "outbound" });
});

test.each(["approve_comment", "unapprove_comment", "reject_comment", "resolve_comment", "moderate_comment", "comment_approve"])(
  "%s moderates a comment on the person's own content, so it shows no card", toolName => {
    expect(ask(toolName)).toMatchObject({ confirmation: "none", reason: null });
  });

const ownCopy = ["hide", "pin", "flag", "tag", "label", "star", "archive", "mute", "snooze", "restore", "draft"];
test.each(["email", "message", "dm"].flatMap(item =>
  [...ownCopy.map(verb => `${verb}_${item}`), `mark_${item}_read`, `mark_${item}_unread`]))(
  "%s only changes the person's own copy, so it shows no card", toolName => {
    expect(ask(toolName)).toMatchObject({ confirmation: "none", reason: null });
  });

const clickLabel = (label: string) => ask("browser_click", { browser: { actionHints: [label] } });

test.each([
  "Publish page", "Publish post", "Publish", "Publish theme", "Publish draft page", "Publish content post",
  "Approve message", "Reject email",
])("a button labelled %s can reach other people on any site, so it asks", label => {
  expect(clickLabel(label)).toMatchObject({ confirmation: "confirm", reason: "outbound" });
});

test.each(["Approve comment", "Archive message", "Save draft", "Open page", "View publish history"])(
  "a button labelled %s shows no card", label => {
    expect(clickLabel(label)).toMatchObject({ confirmation: "none", reason: null });
  });

test.each(["publish_page", "pages_publish", "publish_entry", "publish_theme", "content_post_publish"])(
  "the %s tool publishes the site's own content, so it shows no card", toolName => {
    expect(ask(toolName)).toMatchObject({ confirmation: "none", reason: null });
  });
