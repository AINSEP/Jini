/** Email delivery visibility tools (email phases 4-5, 2026-10-22): what uses email, recent sends with
 *  provider feedback, the suppression list and its owner-only removal, feedback setup. Each calls the
 *  same shared operation as its admin route. */
export const mailDeliveryAgentToolCatalog = [{
  name: "mail_get_readiness",
  purpose: "Check whether each site email use (sign-in links, confirmations, forms, newsletters) is ready to send.",
  description: `Reports, per email use on this site (sign-in links, subscription confirmations, form notifications, and newsletters), whether sending is ready right now and why any use is blocked.
Use when: Diagnosing whether a specific email workflow (sign-in links, newsletter confirmations, form notifications, or newsletters) can send or why it is blocked, disabled, or not configured.
Don't use when: Checking overall mail driver/provider configuration and recent provider errors — use system_get_mail_status instead; checking whether providers send delivery/bounce webhooks back — use mail_get_feedback_setup instead; inspecting individual past sends — use mail_list_activity instead; testing live delivery — use mail_send_test instead.
Arguments: Takes no arguments (pass an empty object {}).
Returns: {checkedAt, uses: [{use, label, sendLane (interactive|notification), mailLane (transactional|bulk), state (ready|blocked|disabled|not_configured|unknown), reasons, sender, owner, formsConfigured?, evidence}]}. reasons explain blocked/not_configured states (e.g. sender_not_configured, durable_outbox_not_ready, origin_not_verified, consent_capability_unbound, mail_delivery_unavailable, no_form_notifications). evidence is the last observed send outcome {outcome, at} or null, separate from state (a passing test email does not make a blocked use ready).
Side effects: None; read-only readiness check using each owning feature's own checks without sending email.
Fails when: Caller lacks admin.forms.manage (MAIL_DELIVERY_FORBIDDEN) or input is not an object (ToolInputError). If one use's check fails, that row reports state "unknown" while other rows still return.
Keywords: email readiness, can site send email, blocked email workflows. Example requests: "Can our site send sign-in links and form notifications right now?" "Why are newsletter emails blocked from sending?"`,
  sideEffects: "none" as const,
  authorization: { permission: "admin.forms.manage" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}, {
  name: "mail_list_activity",
  purpose: "List recent site email sends with outcomes, providers, and optional filters.",
  description: `Lists recent email sends from this site, newest first, with delivery outcomes, lanes, provider IDs, and error codes.
Use when: Checking whether recent emails were accepted, delivered, bounced, complained, suppressed, deferred, failed, or left unknown, or finding an activity id to inspect in detail.
Don't use when: Inspecting the full provider feedback timeline for one known send — use mail_get_activity instead; checking whether email workflows are configured to send — use mail_get_readiness or system_get_mail_status instead; viewing the do-not-send list — use mail_list_suppressions instead.
Arguments: All optional — outcome ("accepted" | "delivered" | "bounced" | "complained" | "suppressed" | "deferred" | "failed" | "unknown"), use ("sign_in" | "newsletter_confirmation" | "form_notification" | "newsletter" | "test" | "unknown"), recipient (exact email address, max 254 chars; requires mail.activity.read), limit (integer 1-100, default 25, clamped), and cursor (nextCursor from the previous page).
Returns: {access ("full" | "masked"), items: [{id?, recipient, use, outcome, lane, providerId, providerMessageId?, message?, deliveryMode?, originalRecipient?, errorCode, createdAt, updatedAt}], nextCursor, empty ("none_recorded" | "no_matches" | null)}. outcome "accepted" means the provider took the message (not proof of inbox delivery) and "unknown" means the provider may have taken it (do not resend blindly). With mail.activity.read, recipients are full and items include id for mail_get_activity; with only admin.forms.manage, recipients are masked and ids are omitted. Never returns message bodies or sign-in links.
Side effects: None; read-only log query.
Fails when: Caller lacks mail.activity.read or admin.forms.manage (MAIL_DELIVERY_FORBIDDEN), mail activity tracking is unavailable (MAIL_DELIVERY_UNAVAILABLE), or input/filter/cursor values are invalid (ToolInputError).
Keywords: email history, recent sent emails, check email delivery. Example requests: "Did the sign-in email to alice@example.com go through?" "Show me any emails that bounced or failed recently."`,
  sideEffects: "none" as const,
  authorization: { permission: "mail.activity.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {
    outcome: { type: "string", enum: ["accepted", "delivered", "bounced", "complained", "suppressed", "deferred", "failed", "unknown"] },
    use: { type: "string", enum: ["sign_in", "newsletter_confirmation", "form_notification", "newsletter", "test", "unknown"] },
    recipient: { type: "string", maxLength: 254, description: "One exact address." },
    limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Page size; default 25." },
    cursor: { type: "string", description: "nextCursor from the previous page." },
  } },
}, {
  name: "mail_get_activity",
  // Activity IDs are base64url-encoded pairs. This one contains a fictional send and address.
  inputExample: { activityId: "WyJleGFtcGxlLXNlbmQiLCJyZWFkZXJAZXhhbXBsZS50ZXN0Il0" },
  purpose: "Show one email send and its provider delivery, bounce, and complaint timeline.",
  description: `Shows full metadata and the provider feedback event timeline for one email send identified by its activityId.
Use when: Inspecting why a specific email bounced, got a complaint, or whether delivery feedback arrived for an id returned by mail_list_activity.
Don't use when: Searching or browsing recent sends without an activityId — use mail_list_activity instead; checking if the address is currently blocked from future sends — use mail_list_suppressions instead; checking whether provider feedback webhooks are configured — use mail_get_feedback_setup instead.
Arguments: activityId (required string) — an id from a mail_list_activity item (opaque identifier).
Returns: {activity: {id, recipient, use, outcome, lane, providerId, providerMessageId, message, deliveryMode?, originalRecipient?, errorCode, createdAt, updatedAt}, feedback: [{kind ("delivered" | "bounced" | "complained"), hardBounce, providerId, occurredAt, receivedAt}]}. An empty feedback array means no provider event has been received yet, not that the email was delivered. Never returns message bodies or sign-in links.
Side effects: None; read-only record lookup.
Fails when: Caller lacks mail.activity.read (MAIL_DELIVERY_FORBIDDEN), mail activity storage is unavailable (MAIL_DELIVERY_UNAVAILABLE), or activityId is missing, malformed, or matches no send on this site (ToolInputError).
Keywords: email details, bounce timeline, delivery receipt. Example requests: "Show me the full delivery timeline for that bounced email." "Did we get a hard bounce or complaint event for this send?"`,
  sideEffects: "none" as const,
  authorization: { permission: "mail.activity.read" },
  inputSchema: { type: "object", additionalProperties: false, required: ["activityId"], properties: { activityId: { type: "string", description: "An id from mail_list_activity." } } },
}, {
  name: "mail_list_suppressions",
  purpose: "List email addresses on the site's do-not-send suppression list.",
  description: `Lists email addresses this site will not email (the do-not-send suppression list), newest first, with scope and block reason.
Use when: Checking whether an address is blocked from receiving all emails or newsletters, or finding the exact address and scope before calling mail_remove_suppression.
Don't use when: Removing an address from the do-not-send list — use mail_remove_suppression instead; viewing past send attempts and bounce errors — use mail_list_activity instead.
Arguments: All optional — search (substring of an address or domain, max 254 chars), scope ("all" | "bulk"), reason ("bounced" | "complained" | "manual"), limit (integer 1-100, default 25, clamped), and cursor (nextCursor from the previous page).
Returns: {items: [{address, scope ("all" | "bulk"), reason ("bounced" | "complained" | "manual"), createdAt}], nextCursor, empty ("none_recorded" | "no_matches" | null)}. scope "all" blocks every email (hard bounces, manual blocks); scope "bulk" blocks only newsletters (complaints) while still allowing sign-in links. Suppressions are stored per address across provider switches.
Side effects: None; read-only suppression list query.
Fails when: Caller lacks mail.activity.read (MAIL_DELIVERY_FORBIDDEN), suppression storage is unavailable (MAIL_DELIVERY_UNAVAILABLE), or filter/cursor inputs are invalid (ToolInputError).
Keywords: do-not-send list, blocked email addresses, email suppressions. Example requests: "Is bob@example.com on our email block list?" "Show all addresses blocked because of bounces or complaints."`,
  sideEffects: "none" as const,
  authorization: { permission: "mail.activity.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {
    search: { type: "string", maxLength: 254, description: "Part of an address, e.g. a domain." },
    scope: { type: "string", enum: ["all", "bulk"] },
    reason: { type: "string", enum: ["bounced", "complained", "manual"] },
    limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Page size; default 25." },
    cursor: { type: "string", description: "nextCursor from the previous page." },
  } },
}, {
  name: "mail_remove_suppression",
  inputExample: { address: "reader@example.test", scope: "bulk", reason: "The recipient asked to receive newsletters again." },
  purpose: "Remove one email address from the do-not-send list for a scope after human confirmation.",
  description: `Removes one email address from the site's do-not-send list for a specific scope ("all" or "bulk") after showing a fresh confirmation card with the original block reason.
Use when: Unblocking a specific email address so this site may send to it again after confirming the recipient wants mail or their mailbox issue is fixed.
Don't use when: Checking whether an address is suppressed or which scope it is blocked under — use mail_list_suppressions first; re-subscribing someone to a newsletter (removal only lifts the block and does not restore newsletter consent).
Arguments: address (required string, max 254 chars, the suppressed address), scope (required "all" | "bulk", matching the entry in mail_list_suppressions), and reason (required string, 3-500 chars, written justification recorded in the audit log).
Returns: {removed, removal: {id, address, scope, suppressionReason, suppressedAt, removalReason, removedBy, removedAt}} on confirmation, or the approval handler's non-confirmed result with removed: false if declined or cancelled.
Side effects: Always shows a confirmation card (approval cannot be remembered); on confirmation, deletes the suppression entry for that address and scope and writes an audit record of who removed it, when, and why. Does not subscribe anyone or restore newsletter consent, and a future provider bounce or complaint can block the address again. Changes nothing if declined or cancelled.
Fails when: Caller lacks mail.suppressions.manage (owner only by default; MAIL_DELIVERY_FORBIDDEN), suppression storage is unavailable (MAIL_DELIVERY_UNAVAILABLE), or address/scope/reason are invalid or no matching suppression exists (ToolInputError).
Keywords: unblock email address, remove from suppression list, allow emailing again. Example requests: "Take reader@example.com off our do-not-send list so they can get emails again." "Unblock this customer's email address after they fixed their inbox."`,
  sideEffects: "mutates-durable-state" as const,
  authorization: { permission: "mail.suppressions.manage" },
  inputSchema: { type: "object", additionalProperties: false, required: ["address", "scope", "reason"], properties: {
    address: { type: "string", maxLength: 254, description: "The suppressed address." },
    scope: { type: "string", enum: ["all", "bulk"] },
    reason: { type: "string", minLength: 3, maxLength: 500, description: "Why this address may be mailed again; recorded." },
  } },
}, {
  name: "mail_clear_captured",
  purpose: "Delete all locally captured test emails for this site after human confirmation.",
  description: `Deletes every captured test email stored locally for this site (emails kept instead of sent while sending was off or in test mode; they also expire automatically after 7 days) after showing a fresh confirmation card with the exact count.
Use when: Clearing out accumulated test-mode or console-driver captured emails on this site.
Don't use when: Checking past sent or captured emails — use mail_list_activity instead; removing blocked recipient addresses — use mail_remove_suppression instead; sending a test message — use mail_send_test instead.
Arguments: Takes no arguments (pass an empty object {}).
Returns: {cleared: true, deleted} after confirmation and deletion, {cleared: false, empty: true} when there are no captured test emails to delete (no confirmation card is shown), or the approval handler's non-confirmed result with cleared: false if declined or cancelled.
Side effects: Always shows a confirmation card when at least one capture exists (approval cannot be remembered); on confirmation, permanently deletes only the reviewed set of captured test emails for this site. Does not touch sent-email records, delivery history, or the do-not-send suppression list. Changes nothing if declined, cancelled, or if new captures arrive before confirmation.
Fails when: Caller lacks mail.capture.clear (owner only; MAIL_DELIVERY_FORBIDDEN), input is not an object (ToolInputError), or the capture revision changed after the confirmation card was prepared (ToolInputError; nothing is deleted and the user must be asked again).
Keywords: clear test emails, delete captured emails, empty mail inbox. Example requests: "Delete all the captured test emails on this site." "Clear out the locally saved test messages."`,
  sideEffects: "mutates-durable-state" as const,
  authorization: { permission: "mail.capture.clear" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}, {
  name: "mail_get_feedback_setup",
  purpose: "Check whether active mail providers are configured to report deliveries, bounces, and complaints.",
  description: `Reports, for each active mail provider, whether delivery/bounce/complaint webhook feedback is supported and configured, including the webhook URL, signing secret presence, and last verified event.
Use when: Setting up or troubleshooting bounce, complaint, and delivery tracking webhooks from active mail providers.
Don't use when: Checking whether the site can send email or which provider is active — use system_get_mail_status or mail_get_readiness instead; listing installed mail providers and their sending keys — use mail_list_providers instead; viewing already-received bounce or delivery events for a send — use mail_get_activity instead.
Arguments: Takes no arguments (pass an empty object {}).
Returns: {available, providers: [{providerId, label, lanes, supported, webhookPath, webhookUrl (null until the site's address is verified), signingSecret: {current, previous} or null (each slot has label, configured, updatedAt) (presence only, never the secret; save one via credential_save under that label), lastVerifiedEvent: {kind, receivedAt} | null, state ("unsupported" | "secret_missing" | "no_events_yet" | "receiving")}]}. state "no_events_yet" means configured with no verified events received yet, not proof that feedback is working.
Side effects: None; read-only inspection of provider metadata, credential labels (without decrypting secrets), site origin, and feedback inbox state.
Fails when: Caller lacks admin.forms.manage (MAIL_DELIVERY_FORBIDDEN) or input is not an object (ToolInputError).
Keywords: email webhooks, bounce tracking setup, delivery feedback. Example requests: "Are bounce and delivery webhooks set up for our email provider?" "What webhook URL do I paste into our mail provider for bounce tracking?"`,
  sideEffects: "none" as const,
  authorization: { permission: "admin.forms.manage" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}];
