/** Mail configuration has no existing feature owner; this diagnostic and its two approval-gated
 *  controls share one catalog. */
export const mailStatusAgentToolCatalog = [{
  name: "system_get_mail_status",
  purpose: "Check whether site email delivery is configured, which mail driver is active, and any recent provider errors.",
  description: `Reports whether this site can send real email, the active mail driver, lane readiness, warnings, active providers, and any recent provider error.
Use when: Diagnosing why email or sign-in links are not arriving, or checking whether transactional and bulk email sending is configured.
Don't use when: Discovering installed mail plugins that are switched off (use mail_list_providers), changing the active mail provider (use mail_set_provider), sending a live test message (use mail_send_test), or checking whether a specific email reached a recipient (use mail_list_activity).
Arguments: Optional refresh boolean — pass refresh: true after saving a key or switching providers to bypass the ~30-second cache and re-run provider checks.
Returns: {mailDeliveryAvailable, driver, note} plus, when available, state ("ready" | "unconfigured" | "degraded"), lanes (transactional/bulk provider and state), warnings ("sender_unverified", "sender_unknown"), providers (active adapters with capabilities, credential {required, saved, label}, selectable/refusal, setup fields), checkedAt, and lastError {at, providerId, source, code, message}.
Side effects: None; read-only configuration check that never exposes credentials or sends mail.
Fails when: Caller lacks admin.forms.manage (MAIL_STATUS_FORBIDDEN) or input is not an object (ToolInputError).
Keywords: email status, mail configuration, check email setup. Example requests: "Why aren't emails being sent from our site?" "Check which mail provider is configured right now."`,
  sideEffects: "none" as const,
  authorization: { permission: "admin.forms.manage" },
  inputSchema: { type: "object", additionalProperties: false, properties: { refresh: { type: "boolean", description: "Re-run the provider checks instead of using the briefly cached result." } } },
}, {
  name: "mail_set_provider",
  inputExample: { providerId: "smtp" },
  purpose: "Switch the active mail provider used for all transactional and bulk site email after human confirmation.",
  description: `Switches the site's active mail provider for both transactional and bulk email lanes after mandatory human confirmation.
Use when: Activating an installed, already-configured mail provider to send all site email (sign-in links, confirmations, form notifications, and newsletters).
Don't use when: Checking which providers are installed or configured (use system_get_mail_status or mail_list_providers), saving or rotating a provider's API key (use mail_configure_provider), or verifying delivery end to end (use mail_send_test).
Arguments: Pass providerId (required string id of an installed provider from system_get_mail_status or mail_list_providers).
Returns: {set: true, providerId} after the user confirms and activation succeeds, or the approval handler's non-confirmed result if declined or cancelled.
Side effects: Always shows a confirmation card (approval cannot be remembered); on confirmation, updates the core.mail.provider setting for both lanes and invalidates cached mailers. Does not send email; changes nothing if refused or cancelled.
Fails when: Caller lacks settings.workspace.write (MAIL_STATUS_FORBIDDEN), providerId is missing or invalid (ToolInputError), provider selection is unavailable (MAIL_PROVIDER_CONTROL_UNAVAILABLE), the provider cannot send or lacks its saved key (MAIL_PROVIDER_REFUSED), or the selection changed while the card was open (MAIL_PROVIDER_CHANGED).
Keywords: switch mail provider, change email service, set smtp provider. Example requests: "Switch our website to send emails through SMTP." "Activate the configured mail provider for site emails."`,
  sideEffects: "mutates-durable-state" as const,
  authorization: { permission: "settings.workspace.write" },
  inputSchema: { type: "object", additionalProperties: false, required: ["providerId"], properties: { providerId: { type: "string", description: "An installed provider id from system_get_mail_status." } } },
}, {
  name: "mail_send_test",
  purpose: "Send one test email through the active mail provider and site delivery rules after human confirmation.",
  description: `Sends a single test email through the active mail provider and site delivery rules (suppression, test mode, rate limits) after showing a confirmation card with the resolved destination.
Use when: Verifying email sending end to end after switching providers with mail_set_provider or troubleshooting mail delivery.
Don't use when: Checking mail configuration without sending a message (use system_get_mail_status), changing providers (use mail_set_provider), or reviewing past sent messages (use mail_list_activity).
Arguments: Optional to (single recipient email address, max 254 characters); omit to send to the signed-in operator's own account email address.
Returns: {sent, outcome, to, from, driver, at} where sent is true only for outcome "accepted" (with providerMessageId; not proof of inbox delivery) or "redirected" (with redirectedTo and providerMessageId), and false for "captured" (with where: "capture" | "console" and providerMessageId) or "failed" / "unknown" (with errorCode, message, retryable, and optional retryAfterMs).
Side effects: Shows a confirmation card; on confirmation, dispatches one test email (or captures/redirects it under test mode) and records a delivery attempt. Changes nothing if declined or cancelled.
Fails when: Caller lacks admin.forms.manage (MAIL_STATUS_FORBIDDEN), to is invalid or input is not an object (ToolInputError), or repeated test sends are throttled (MAIL_TEST_DUPLICATE, MAIL_TEST_RATE_LIMITED); provider-side failures return outcome "failed" or "unknown" with errorCode.
Keywords: test email, send test message, verify mail delivery. Example requests: "Send me a test email to make sure our mail setup works." "Try sending a test message to check if emails are going out."`,
  sideEffects: "mutates-durable-state" as const,
  authorization: { permission: "admin.forms.manage" },
  inputSchema: { type: "object", additionalProperties: false, properties: { to: { type: "string", maxLength: 254, description: "One recipient address; omit to use your own account address." } } },
}];
