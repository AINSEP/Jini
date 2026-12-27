---
"@jini-ai/agent-plugins": patch
---

Gmail `mail.update_draft` now edits drafts with attachments, inline images or HTML in place. Changing only the recipients or subject keeps the whole body byte for byte; new text keeps attachments and inline parts, and is refused with a specific reason only where formatting or split text would be lost.
