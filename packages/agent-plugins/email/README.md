# Email agent plugin

Run the optional email MCP server using the host's plugin stdio caller. Its credential port
supplies JSON with address, authservId, imap, and smtp. The server settings contain host, user,
password, and optionally port. SMTP also requires security set to tls or starttls. The trusted
Authentication-Results service must be the one that prepends the inbox's message authentication
headers.

Resolve EMAIL_INBOX_CREDENTIAL for inspection and reads. Resolve EMAIL_APPROVED_SEND_CREDENTIAL
only for an already approved and paired delivery, and scope the grant to channel_deliver. Keep
the grant and the paired peer out of model-generated arguments. The plugin publishes delivery as
a write and refuses it when the approved-send credential is absent. The host owns pairing,
confirmation, dispatch backoff, and any retry policy. An uncertain receipt must be reconciled
without blindly retrying.

The receive result supplies each update with a string cursor containing the IMAP UID validity
and UID. Persist it per linked account only after processing the corresponding update. Once an
entire response has been handled, save its checkpoint to advance past mail that was filtered.
Discard old numeric cursors during migration. Send the saved cursor back on the next poll.
