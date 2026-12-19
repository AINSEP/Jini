# @jini-ai/messaging

**Placeholder.** The package defines outbound text notifications from an agent to its owner.

| Area | Status |
|---|---|
| `MessagingPort.send(text, recipient, options?)` and `Transport` | Implemented. The port forwards the request to an injected transport and returns a typed result. |
| Telegram delivery | Not implemented. The adapter always returns `not_implemented`, without reading configuration or making a network request. |
| SMS delivery | Not implemented. |
| `messaging.notify_owner` | Definition only. Disabled by default, with no handler or runtime registration. |
| Owner identity, recipient configuration, credentials and delivery policy | Not implemented. These are host responsibilities for future integration. |
| Inbound messages, webhooks and agent commands | Out of scope. |

A host can bind its own `Transport` with `createMessagingPort(transport)`. At the port boundary, the host supplies a recipient ID understood by that transport. The agent tool schema accepts only message text. A future handler must resolve the owner recipient from trusted host configuration.

See [source-map.md](source-map.md) for the Hermes audit and the follow-up extraction scope.
