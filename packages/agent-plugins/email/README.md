# Email agent plugin

Run the optional email MCP server using the host's plugin stdio caller. Its credential port
supplies JSON with address, authservId, imap, and smtp. The server settings contain host, user,
password, and optionally port. SMTP also requires security set to tls or starttls. The trusted
Authentication-Results service must be the one that prepends the inbox's message authentication
headers. Set the optional top-level `fromName` and `defaultSubject` fields to supply a sender
display name and a subject for new messages. Replies keep their thread subject.

Resolve EMAIL_INBOX_CREDENTIAL for inspection and reads. Resolve EMAIL_APPROVED_SEND_CREDENTIAL
only for an already approved and paired delivery, and scope the grant to channel_deliver. Keep
the grant and the paired peer out of model-generated arguments. The plugin publishes delivery as
a write and refuses it when the approved-send credential is absent. The host owns pairing,
confirmation, dispatch backoff, and any retry policy. An uncertain receipt must be reconciled
without blindly retrying.

The receive result supplies each update with a string cursor containing the IMAP UID validity
and UID. Persist it per linked account only after processing the corresponding update. Once an
entire response has been handled, save its checkpoint to advance past mail that was filtered.
A host that saved a bare UID number from an earlier implementation can pass it as the cursor once.
It is read as a UID in the current mailbox epoch, the result carries a `notice` saying a mailbox
reset could not be checked, and the returned checkpoint has the full form. A number above the
newest UID starts again from the beginning. Deduplicate using the message IDs already recorded by
the host. Persist the new string checkpoint.
