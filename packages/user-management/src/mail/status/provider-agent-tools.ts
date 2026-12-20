/** Mail provider configuration tools (email phase 2, 2026-10-22). Both are read-only: configuring
 *  hands the secret entry to `credential_save`'s human form, and switching stays with the
 *  approval-gated `mail_set_provider` (`./agent-tools.ts`). */
export const mailProviderAgentToolCatalog = [{
  name: "mail_list_providers",
  purpose: "List active mail adapters and installed outbound-mail plugins without exposing secrets.",
  description: `List active mail adapters and discover installed outbound-mail plugins, including disabled ones, without returning any secrets.
Use when: Discovering which mail providers or mail plugins are installed, checking whether a provider has a saved credential or setup fields, or inspecting why a provider cannot be selected yet before calling mail_configure_provider or mail_set_provider.
Don't use when: Checking whether live email delivery is currently working or diagnosing delivery failures — use system_get_mail_status instead; preparing a provider's API key — use mail_configure_provider instead; switching the active mail provider — use mail_set_provider instead; enabling a disabled plugin — read its setup with load_agent_plugin and enable it with plugins_set_enabled (family agent-plugin). If availablePlugins is absent, check search_agent_plugin_local before claiming a provider is missing.
Arguments: Takes no arguments (pass an empty object {}).
Returns: { setting: { transactional, bulk }, providers, refusals, availablePlugins? }. Each provider has id, label, origin (core|plugin), hosted, lanes, capabilities { feedback, domainVerification, rateLimit }, credential { required, saved, label, credentialId, updatedAt } (presence only, never the key), selectable, refusal, and setup.fields. refusals lists plugin providers that failed to load; availablePlugins lists installed outbound-mail plugins with pluginId, description, enabled, and mcpServers. Pass a provider id to mail_configure_provider or mail_set_provider.
Side effects: None; read-only listing of providers, credential metadata, and plugin inventory with no decryption.
Fails when: Caller lacks admin.forms.manage permission (MAIL_PROVIDERS_FORBIDDEN), input is not an object (ToolInputError), or mail provider configuration is unavailable on this server (ToolInputError from MAIL_PROVIDER_CONTROL_UNAVAILABLE).
Keywords: mail providers, email services, smtp plugins, "What email providers can I use on this site?", "Check if Resend or SMTP is installed"`,
  sideEffects: "none" as const,
  authorization: { permission: "admin.forms.manage" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}, {
  name: "mail_configure_provider",
  purpose: "Plan key setup for an installed mail provider without activating it.",
  inputExample: { providerId: "smtp" },
  description: `Prepare an installed mail provider's credential setup plan without activating the provider or handling secrets directly.
Use when: Setting up a missing API key or credential for an installed mail provider before switching to it with mail_set_provider.
Don't use when: Checking which mail providers are installed — use mail_list_providers instead; activating or switching the active mail provider — use mail_set_provider instead; testing email delivery — use mail_send_test instead; providers that require no key can be selected directly with mail_set_provider.
Arguments: providerId (required string) must be an installed provider id returned by mail_list_providers. Never ask the user for a key in chat or pass a secret in any tool argument.
Returns: { activated: false, provider, credential: { action (create|rotate), label, category, baseUrl?, credentialId? }, followUps, note?, credentialSetup? }. When a key already exists (action "rotate"), returns note and empty followUps without credentialSetup (do not replace an existing key unless explicitly asked). When missing (action "create"), returns credentialSetup for credential_save and any followUps (such as custom_credential_set_username for SMTP); call credential_copy_from_project first to show Shared Keys or keys on other sites (including Enter a new key), and open credential_save with credentialSetup's prefill only if credential_copy_from_project is unavailable.
Side effects: None; read-only planning only. Saving or rotating the key happens in the separate secure form, and switching the active provider stays with mail_set_provider.
Fails when: Caller lacks custom-credentials.write permission (MAIL_PROVIDERS_FORBIDDEN), providerId is missing or invalid (ToolInputError), mail provider control is unavailable (ToolInputError from MAIL_PROVIDER_CONTROL_UNAVAILABLE), providerId is not installed (ToolInputError from MAIL_PROVIDER_NOT_FOUND), or the provider needs no saved key (ToolInputError from MAIL_PROVIDER_KEYLESS).
Keywords: configure mail key, set up smtp, email api key, "Set up my Postmark API key for sending email", "Connect an SMTP mail provider"`,
  sideEffects: "none" as const,
  authorization: { permission: "custom-credentials.write" },
  inputSchema: { type: "object", additionalProperties: false, required: ["providerId"], properties: { providerId: { type: "string", description: "An installed provider id from mail_list_providers." } } },
}];
