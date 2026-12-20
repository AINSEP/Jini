---
name: slack-channel-setup
description: Connect a Slack Socket Mode app for direct messages and replies in selected channels.
---

1. Create a dedicated workspace app and enable Socket Mode. Create an app token with `connections:write`. Enable the Messages tab in App Home and allow users to send messages.
2. Grant the bot `chat:write` and `im:history`. Add `channels:history` for selected public channels and `groups:history` for selected private channels. Subscribe to the matching `message.im`, `message.channels` and `message.groups` bot events. Install the app and invite it into each selected channel.
3. Save the app token, bot token, and up to 32 channel IDs through the host credential UI as `appToken`, `botToken` and `channelIds`. Use an empty array for direct messages only.
4. Use the host pairing flow from a direct message or an approved channel. Keep a socket connection running while testing a message and its thread reply. People with channel access can read that reply.
5. Review the exact peer and text before approving a separate send. Check the channel before retrying if the receipt is uncertain.

[Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/)
