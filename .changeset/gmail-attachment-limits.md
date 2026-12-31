---
"@jini-ai/agent-plugins": patch
---

A host can set the Gmail draft file limits (`maxAttachmentBytes`, `maxDraftFiles`, or
`JINI_GMAIL_MAX_ATTACHMENT_BYTES` and `JINI_GMAIL_MAX_DRAFT_FILES`); the tool text and the check use
them. An attached email with no size of its own shows the sum of its parts, or no size.
