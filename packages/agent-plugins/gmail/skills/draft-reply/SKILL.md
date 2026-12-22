---
name: draft-reply
description: Prepare a reviewable Gmail draft from a conversation.
---

Find the thread with mail.search and read it with mail.read_thread. Choose the
parent message and verify whether Reply-To or From names the intended recipient.
Ask for clarification when the recipients or commitments are ambiguous.

Use mail.create_draft with the parent message ID, explicit recipients, and a
plain-text body. Show the sender, recipients, subject, attachment names, and
complete body from sendReview for review. Use mail.update_draft with the current
draft and message IDs to revise it.

Send only after the user explicitly requests delivery and the host approves the
action. Pass the latest draft and message IDs and every sendReview field, with
the body exactly as returned, to mail.send_draft. If sendReview is null, or the
send is refused because the text cannot be checked, ask the user to review and
send it from the mailbox. If sending is uncertain, ask the user to check Sent and
Drafts before retrying.
