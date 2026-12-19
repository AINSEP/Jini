# WhatsApp agent plugin

The optional stdio server exposes these host-facing tools.

- `channel_inspect` verifies a configured business number.
- `channel_webhook` verifies subscription challenges and signed event bytes. It returns normalized private messages, voice references, and delivery receipts.
- `channel_deliver` sends approved plain text to a private recipient.
- `channel_attach` sends an approved PDF, CSV, or PNG.
- `channel_audio` downloads a bounded inbound voice note server-side.

Bind the host's `createPluginStdioCaller` to the package's `mcp.json` entry. Resolve the vault credential in `credentialEnv` as `JINI_WHATSAPP_CREDENTIAL` with JSON fields `phoneNumberId`, `accessToken`, `appSecret`, and `verifyToken`. Issue a new grant for each call. For `channel_deliver` and `channel_attach`, the host confirms the exact recipient and content before setting `JINI_WHATSAPP_APPROVED_TOOL` to the approved tool name in the scoped launch environment. Keep this value out of general launch settings and tool arguments. Treat an uncertain delivery outcome as possibly sent.

The host owns webhook route setup, request rate limits, account selection, pairing, duplicate detection, and delivery state. Forward raw POST bytes as base64 with the `x-hub-signature-256` value, or pass the unparsed query string for a GET challenge. Only process the normalized results for the configured account and paired recipient.
