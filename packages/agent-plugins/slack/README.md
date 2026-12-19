# Slack

The host supplies one JSON credential per authorized bot installation. Set
`appToken` to the Socket Mode app token, `botToken` to the bot token, and
`channelIds` to the allowed public or private channel IDs. The plugin also
receives direct messages and returns normalized thread and cursor information.
Pairing and routing to a workspace or chat are owned by the host.

For inbound messages, create one `createSlackConnector` instance per connection
and call `receive` with the last persisted cursor. Call `close` when replacing
the credential, switching accounts, or shutting down. The socket listener can
also run in a host-owned persistent MCP process. The disposable per-call
lifecycle stdio helper is suitable for inspection and sending.

For scoped MCP calls, supply `JINI_SLACK_CREDENTIAL` via the host lifecycle
credential port. For a send, require confirmation of the receiver and text
before issuing the one-call grant containing
`JINI_SLACK_APPROVED_TOOL=channel_deliver`. A long-running polling process
should start without that authorization marker.
