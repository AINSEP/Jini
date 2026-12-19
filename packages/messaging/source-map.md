# Messaging source map

## Jini audit

| Jini source | Finding |
|---|---|
| `packages/agent-runtime/src/defs/hermes/index.ts` | Hermes executable discovery, ACP launch and model enumeration. No outbound notification code. |
| `packages/agent-runtime/src/defs/hermes/executable.ts` | Defines the `HERMES_BIN` executable override. |
| `packages/agent-runtime/src/agent-protocol/pi-rpc/session.ts` | Protocol-level `notify` method. It does not send owner notifications. |
| `packages/agent-runtime/src/skills/chat-motion-overlay/assets/remotion-template/src/components/types.ts` | Telegram appears as a visual chat container only. |
| `packages/mcp/src/federation/trust.ts` | Telegram and SMS appear in tool trust classification. |
| `packages/cms/forms/src/notify-subscriber.ts` | Form submission notification subscriber. Its event and delivery contracts are specific to forms. |
| `packages/core/src/primitives/result.ts` and `packages/core/src/agent-tools.ts` | The placeholder reuses the shared result and agent tool definition types through public exports. |

No Hermes sender was available to port. The contracts and stubs under `src/` are new Jini code. DIFM source was unavailable, so no DIFM files were copied.

## Future DIFM extraction

Start with `packages/agent-runtime/src/defs/hermes/` in DIFM, then run `rg -in 'telegram|sms|notify' packages` from that checkout. Trace the agent-to-owner notification call through recipient resolution and the transport. Confirm and record exact source paths and revisions when those files are available.

Extract only the outbound sender and reusable request formatting, delivery error mapping and transport tests where present. Keep product defaults, credentials and owner-recipient resolution in the host. Inbound polling, webhooks, replies that feed the agent and remote commands are out of scope.
