---
name: signal-channel-setup
description: Connect a linked Signal account through a private signal-cli REST bridge.
---

1. Run the bridge in normal or native mode and link a dedicated account or device. Give the host sole ownership of polling for that account. Use a loopback HTTP origin or a trusted HTTPS origin with restricted access.
2. Use the host credential UI to save the bare `baseUrl` and linked E.164 `number` or account UUID. Include `bearerToken` when the HTTPS proxy requires it. Verify the account with `channel_inspect`.
3. Complete the host pairing flow in a private chat. Keep the bridge and polling connection active while sending a test message.
4. Approve the exact recipient and text before sending. The acceptance receipt includes the message timestamp. Check the conversation before retrying an uncertain send. Use a quoted reply when the host asks for a response to a specific message.

[Signal CLI REST bridge](https://github.com/bbernhard/signal-cli-rest-api)
