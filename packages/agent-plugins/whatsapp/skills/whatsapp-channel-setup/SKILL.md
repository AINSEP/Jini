---
name: whatsapp-channel-setup
description: Connect a WhatsApp Business account and accept signed messages and delivery receipts.
---

1. Set up a dedicated Business Cloud API number. Get its phone number ID, an access token with messaging and management permissions, and the app secret. Create a separate random URL-safe webhook verification token with at least 32 characters.
2. Save `phoneNumberId`, `accessToken`, `appSecret`, and `verifyToken` in the host credential UI. Verify the account with `channel_inspect`.
3. Expose the host's webhook route over HTTPS. Preserve its query string, original request bytes, and signature header for `channel_webhook`. Keep the callback query and body out of logs. Register the verification token and subscribe to the messages field for the Business Account.
4. Pair from a private chat using the host pairing flow. Send a test message and verify that the host associates it with the paired conversation.
5. Approve the exact recipient and content before sending. The initial receipt records API acceptance. Use the webhook delivery events for subsequent status. Free-form text requires the provider's open customer service window.

[WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/)
