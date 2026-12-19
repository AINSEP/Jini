---
name: telegram-channel-setup
description: Connect a dedicated Telegram polling bot for private messages and notifications.
---

1. Create a dedicated bot with BotFather. Save the bot token through the host credential UI. Keep other polling clients and webhooks disconnected from this bot.
2. Verify the bot with `channel_inspect`. Follow the host's pairing flow from a private chat with the bot and send a test message.
3. Read new messages with `channel_receive` and persist the acknowledged cursor through the host. Use `channel_audio` for a supported voice note.
4. Approve the exact conversation, text or attachment before sending. Check the chat before retrying an uncertain result. Follow the host's review and reply flow for actions started from the chat.

[Telegram bot setup](https://core.telegram.org/bots/features#botfather)
