---
name: discord-channel-setup
description: Connect a Discord bot to direct messages and explicitly selected server channels.
---

1. Create an application and bot in the Discord Developer Portal. If using server channels, install the bot and grant it View Channel, Send Messages, and Read Message History on those channels. Grant Send Messages in Threads for any selected threads. Enable Message Content Intent for server channels and check that the Discord account can message the bot directly.
2. In Discord, enable Developer Mode and copy the ID of each selected channel or thread. In the host credential store, save the bot token and up to 32 selected IDs as JSON with `botToken` and `channelIds`. Use an empty list for direct messages only.
3. Enable the connector through your host. Follow the host's pairing flow in a direct conversation or a channel whose members you trust. Keep the host connection running so it can read the gateway.
4. When sending, review the destination and exact text before approving. People with channel access can see messages sent there. An accepted receipt means the API accepted the message. If delivery is uncertain, check Discord before trying again.

[Discord setup](https://docs.discord.com/developers/quick-start/getting-started) · [Gateway intents](https://docs.discord.com/developers/events/gateway#gateway-intents)
