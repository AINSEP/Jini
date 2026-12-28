---
name: draft-reply
description: Prepare a reviewable Gmail draft from a conversation.
---

Find the thread with mail.search and read it with mail.read_thread. Choose the
parent message and verify whether Reply-To or From names the intended recipient.
Ask for clarification when the recipients or commitments are ambiguous.

Use mail.create_draft with the parent message ID, explicit recipients, and a
plain-text body. If the host provides file references for Library files shared
for this action, pass them as files in the same call. Use sendReview to show the sender, recipients, subject,
attachments, and complete body. If sendReview is null, explain sendReviewUnavailable and direct the user to
the mailbox to review the draft. Use mail.update_draft with the current draft and
message IDs to revise it.

Send only after the user explicitly requests delivery and the host approves the
action. Pass the latest draft and message IDs and exact sendReview fields to
mail.send_draft, including the full body unchanged and the
HTML note when there is one. If sending is uncertain, ask the user to check Sent and Drafts
before retrying.
