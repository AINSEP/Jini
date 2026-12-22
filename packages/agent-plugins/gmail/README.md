# Gmail

Opt in by installing and activating the plugin. Launch the stdio server named
**gmail** from the installed revision using the host's scoped credential caller.

The host obtains an OAuth access token for the chosen account. Request
https://www.googleapis.com/auth/gmail.readonly for inbox reads and
https://www.googleapis.com/auth/gmail.compose for draft operations. Resolve
the authorized token through the host credential port as
**JINI_GMAIL_ACCESS_TOKEN**.

For **mail.create_draft**, **mail.update_draft**, and **mail.send_draft**, require
host approval for the exact tool and arguments before issuing a one-call credential
grant. For those grants, the host sets **JINI_GMAIL_APPROVED_TOOL** to the approved
tool name. Read grants omit this variable. Keep both values out of model inputs and
static MCP configuration. The child consumes the write approval on its first
matching call. The host owns approval prompts, grant scope, OAuth refresh, and vault storage.

**mail.send_draft** takes the message text and attachment names, so the approval
shows what will be sent. It compares them with the saved draft, ignoring only line
endings and trailing newlines. Drafts with an HTML version, several text parts or
text the mailbox does not return inline must be reviewed and sent from the mailbox.

Keep inbox summaries read-only by invoking **mail.list_unread** and
**mail.read_thread** with read grants. Schedule them through the host if needed.
