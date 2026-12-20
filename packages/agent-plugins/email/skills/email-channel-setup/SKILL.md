---
name: email-channel-setup
description: Connect dedicated IMAP and SMTP mailboxes for authenticated inbound messages and threaded replies.
---

1. Use a mailbox with IMAP over TLS and SMTP with implicit TLS or required STARTTLS. Ask the inbox administrator for the trusted `authservId`. The inbound service must remove forged authentication results and add the authoritative first Authentication-Results header with aligned DMARC results.
2. Save the mailbox address, `authservId`, and IMAP and SMTP server settings through the host credential UI. Provide each server's host, username, password and any custom port. SMTP uses `security` set to `tls` or `starttls`. Verify both logins using `channel_inspect`.
3. Use the host pairing flow with a message from the owner's authenticated From address. Send a test message, then check that a reply preserves the original Message-ID and References chain.
4. Persist the authenticated inbox checkpoint through the host. For separate outbound mail, review the exact destination and body. SMTP acceptance is recorded in the receipt. Reconcile an uncertain send with the recipient or server before retrying.

[Mail authentication trust boundaries](https://www.rfc-editor.org/rfc/rfc8601#section-5) · [DMARC alignment](https://www.rfc-editor.org/rfc/rfc7489#section-3.1)
