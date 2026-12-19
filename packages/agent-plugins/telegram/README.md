# Telegram agent plugin

This optional plugin exchanges bot messages with paired private users. It inspects
the bot, polls for inbound updates, downloads voice notes, and sends protected text
and file attachments.

Use the manifest at `@jini-ai/agent-plugins/telegram` and the stdio entry at
`@jini-ai/agent-plugins/telegram/server.mjs`. The host owns the pairing record,
polling cursor, vault reference, and approval decisions.

Use `createPluginStdioCaller` to invoke the server in the selected trusted plugin
revision. Once the host authorizes the requested call, issue the credential grant
for that exact workspace, revision, server and tool. Bind the host's
`credentialEnv` port to supply `JINI_TELEGRAM_BOT_TOKEN` from the vault. For approved
writes only, also supply `JINI_TELEGRAM_APPROVED_TOOL` with the approved tool name,
`channel_deliver` or `channel_attach`. Omit both from model arguments and the
nonsecret launch environment. Open one child per authorized call.

The host should advance its cursor after processing all returned updates, including
updates without a private message, and deduplicate using the returned cursor. A bot
configured with a webhook or used by another polling process requires an independent
credential. Preserve uncertain delivery outcomes and avoid automatic retries when
the provider did not confirm whether delivery occurred.
