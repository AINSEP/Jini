# Discord channel

The optional channel connects a bot to direct conversations and explicitly selected server channels.
The host controls pairing, credential access, and approval before sending text. Supply a credential
object serialized as JSON with `botToken` and `channelIds`. An empty channel list enables DMs only.

Use `@jini-ai/agent-plugins/discord/channel.mjs` to bind one adapter per enabled connection.
Supply a scoped `readCredential` function and an `approveDelivery` port that authorizes the exact
proposed peer, text and reply context. Retain the adapter across receives, acknowledge each cursor
after consuming it, and call `close()` when the connection stops. The scoped service contribution
in `jini-channel-services.json` supplies a `bind` method with the same ports in its workspace scope.

A persistent stdio session can also read the gateway. The stdio launcher supplies
`JINI_DISCORD_CREDENTIAL` from the host credential port. For an approved send, launch a separate
one-call session and supply `JINI_DISCORD_APPROVED_TOOL=channel_deliver` from the same host-only scoped grant.
The receive session should never carry a send grant. Do not open a fresh process on each receive,
since a gateway heartbeat and the unread queue belong to the persistent connection.
