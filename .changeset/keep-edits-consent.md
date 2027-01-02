---
"@jini-ai/admin": patch
---

Leaving the Cookie Consent screen now saves an edit that was still waiting. A failed save is shown, through the optional `onLeaveSaveFailed` prop or the browser's own notice, and the unsaved-changes guard covers edits that are not saved. Publishing no longer forgets a newer draft saved in the meantime. Agreeing to leave without refused edits does not send them again, a link to another tab of the screen does not ask, and a reload waits for a running save. The before-link-navigation event now carries `samePath`.
