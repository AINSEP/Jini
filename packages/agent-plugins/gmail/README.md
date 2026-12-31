# Gmail

Opt in by installing and activating the plugin. Launch the stdio server named
**gmail** from the installed revision using the host's scoped credential caller.

The host obtains an OAuth access token for the chosen account. Request
https://www.googleapis.com/auth/gmail.readonly for inbox reads and
https://www.googleapis.com/auth/gmail.compose for draft operations. Resolve
the authorized token through the host credential port as
**JINI_GMAIL_ACCESS_TOKEN**.

**mail.attach_file** is offered only with a files port: `createMailboxTools({ files })`,
or **JINI_GMAIL_FILES_MODULE**, a file URL of a module exporting `files`. The port is
`files.read(fileId, { maxBytes, signal })` returning `{ name, mimeType, bytes }`. The
host decides which files an ID may reach; the model never supplies a path. A draft takes up to 4
files and 3 MiB in total by default; a host changes that with `createMailboxTools({ maxDraftFiles,
maxAttachmentBytes })` or **JINI_GMAIL_MAX_DRAFT_FILES** and **JINI_GMAIL_MAX_ATTACHMENT_BYTES**.

**mail.update_draft** keeps a draft's attachments and inline parts exactly. Passing the current
text unchanged changes only the recipients or subject and leaves the body, including formatted
HTML, byte for byte. New text replaces a plain-text body or an HTML body without formatting; it
is refused, with the reason, where it would lose formatting, part of a split text, or a signed
or encrypted body. With a files port, **mail.create_draft** and **mail.update_draft** also take
`files` (`fileId` and `fileName`). Pass approved Library files in the create call
to save the body and attachments as one draft. Every file must be available
through the same host files port before the draft is saved.

For **mail.create_draft**, **mail.update_draft**, **mail.send_draft**, **mail.delete_draft**,
and **mail.attach_file**, require
host approval for the exact tool and arguments before issuing a one-call credential
grant. For those grants, the host sets **JINI_GMAIL_APPROVED_TOOL** to the approved
tool name. Read grants omit this variable. Keep both values out of model inputs and
static MCP configuration. The child consumes the write approval on its first
matching call. The host owns approval prompts, grant scope, OAuth refresh, and vault storage.

For **mail.send_draft**, give the user access to the complete reviewed body and
attachment list before accepting approval. Pass the exact `sendReview.body` as
the approval card's scrollable `detail.value` with a label such as “Message body”.
A host with its own approval UI should use a scrollable plain-text area for the
same value. A send review requires exactly one complete, readable plain-text
body. If the draft has no `sendReview`, show `sendReviewUnavailable` so the user
knows why they need to review and send it in their mailbox.

Keep inbox summaries read-only by invoking **mail.list_unread** and
**mail.read_thread** with read grants. Schedule them through the host if needed.
